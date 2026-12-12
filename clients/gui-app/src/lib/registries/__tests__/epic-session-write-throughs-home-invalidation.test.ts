import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  QueryObserver,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import type { GetTaskContextsResponse } from "@traycer/protocol/host/epic/unary-schemas";
import { createAppQueryClient } from "@/lib/query-client";
import { hostQueryKeys } from "@/lib/query-keys";
import { openTaskContextReadKey } from "@/lib/query-keys/host-query-keys";
import {
  attachEpicSessionWriteThroughs,
  type EpicSessionWriteThroughs,
} from "@/lib/registries/epic-session-write-throughs";
import type { EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";

/**
 * The open epic's durability decides its task's `home`, and every cache that
 * holds that marker for the account is stale when it moves. The invalidation
 * is the NAMED task's, on every host the account has read it through, in both
 * the strip's presentation read and a title batch that names it. Another
 * account's entries and other tasks' entries are not its business.
 */

const EPIC_ID = "epic-home";
const OTHER_EPIC = "epic-elsewhere";
const USER_ID = "user-home";
const OTHER_USER = "user-someone-else";
const HOST_A = "host-a";
const HOST_B = "host-b";

const noopEpicStreamClientFactory: EpicStreamClientFactory = () => ({
  applyUpdate: () => undefined,
  awareness: () => undefined,
  applyArtifactRoomUpdate: () => undefined,
  artifactRoomAwareness: () => undefined,
  retryMigration: () => undefined,
  close: () => undefined,
});

const ANSWER: GetTaskContextsResponse = { tasks: {} };

describe("the open epic's home change", () => {
  let queryClient: QueryClient;
  let handle: OpenedStoreForTest;
  let writeThroughs: EpicSessionWriteThroughs;

  beforeEach(() => {
    queryClient = createAppQueryClient();
    handle = openStoreForTest({
      epicId: EPIC_ID,
      userId: USER_ID,
      factories: {
        streamClientFactory: noopEpicStreamClientFactory,
        laneSelection: null,
      },
      writeCommand: null,
    });
    // A live session: loaded, on an open host transport, with no home claim
    // yet, so attaching writes nothing.
    handle.store.setState({
      snapshotLoaded: true,
      hostTransportStatus: "open",
      hasFreshCloudSyncStatus: false,
      durabilityStatus: null,
    });
    writeThroughs = attachEpicSessionWriteThroughs({
      epicId: EPIC_ID,
      handle,
      readTabIds: () => [],
      queryClient,
      cacheUserId: USER_ID,
      isCurrent: () => true,
    });
  });

  afterEach(() => {
    writeThroughs.detach();
    handle.dispose();
    queryClient.clear();
  });

  /** Entries that name the epic for the account, and ones that must be spared. */
  function seed(): {
    readonly named: readonly QueryKey[];
    readonly spared: readonly QueryKey[];
  } {
    const named: QueryKey[] = [
      openTaskContextReadKey(HOST_A, USER_ID, EPIC_ID),
      openTaskContextReadKey(HOST_B, USER_ID, EPIC_ID),
      hostQueryKeys.epicTaskContexts(HOST_A, USER_ID, [OTHER_EPIC, EPIC_ID]),
    ];
    const spared: QueryKey[] = [
      // Another account's reads of the same task, on the same hosts.
      openTaskContextReadKey(HOST_A, OTHER_USER, EPIC_ID),
      hostQueryKeys.epicTaskContexts(HOST_A, OTHER_USER, [EPIC_ID]),
      // This account's reads of other tasks.
      openTaskContextReadKey(HOST_A, USER_ID, OTHER_EPIC),
      hostQueryKeys.epicTaskContexts(HOST_A, USER_ID, [OTHER_EPIC]),
    ];
    for (const key of [...named, ...spared]) {
      queryClient.setQueryData(key, ANSWER);
    }
    return { named, spared };
  }

  function invalidated(key: QueryKey): boolean | undefined {
    return queryClient.getQueryState(key)?.isInvalidated;
  }

  it.each([
    ["going local", "local"],
    ["promoting to the cloud", "cloud"],
  ] as const)(
    "invalidates the named task's reads on every host for the account when %s, and nothing else",
    (_label, status) => {
      const { named, spared } = seed();
      for (const key of [...named, ...spared]) {
        expect(invalidated(key)).toBe(false);
      }

      handle.store.setState({
        hasFreshCloudSyncStatus: true,
        durabilityStatus: status,
      });

      for (const key of named) expect(invalidated(key)).toBe(true);
      for (const key of spared) expect(invalidated(key)).toBe(false);
    },
  );

  it("invalidates again for the opposite home, and not for a repeat of the same one", () => {
    handle.store.setState({
      hasFreshCloudSyncStatus: true,
      durabilityStatus: "local",
    });
    const { named, spared } = seed();

    // Same home restated: nothing moved.
    handle.store.setState({ durabilityStatus: "local" });
    for (const key of [...named, ...spared]) {
      expect(invalidated(key)).toBe(false);
    }

    handle.store.setState({ durabilityStatus: "cloud" });
    for (const key of named) expect(invalidated(key)).toBe(true);
    for (const key of spared) expect(invalidated(key)).toBe(false);
  });

  it("says nothing before a fresh cloud-status frame, while paused, or while not live", () => {
    const { named } = seed();

    handle.store.setState({ durabilityStatus: "local" });
    handle.store.setState({
      hasFreshCloudSyncStatus: true,
      durabilityStatus: "paused",
    });
    handle.store.setState({
      hasFreshCloudSyncStatus: true,
      durabilityStatus: "local",
      hostTransportStatus: "closed",
    });

    for (const key of named) expect(invalidated(key)).toBe(false);
  });

  describe("what an omitted or unsettled status says about home", () => {
    it("is the cloud answer from a peer that negotiated durability but predates the legs", () => {
      const { named, spared } = seed();

      // `@1.4`/`@1.5` have no `cloud` member: an epic that finished promotion
      // reports its new home by omitting the key.
      handle.store.setState({
        hasFreshCloudSyncStatus: true,
        durabilityStatus: null,
        durabilityStatusNegotiated: true,
        durabilityLegsNegotiated: false,
      });

      for (const key of named) expect(invalidated(key)).toBe(true);
      for (const key of spared) expect(invalidated(key)).toBe(false);
    });

    it.each([
      [
        "an omission from a modern peer",
        {
          durabilityStatus: null,
          durabilityStatusNegotiated: true,
          durabilityLegsNegotiated: true,
        },
      ],
      [
        "an omission before the peer negotiated durability",
        {
          durabilityStatus: null,
          durabilityStatusNegotiated: false,
          durabilityLegsNegotiated: false,
        },
      ],
      [
        "an explicit unknown",
        {
          durabilityStatus: "unknown",
          durabilityStatusNegotiated: true,
          durabilityLegsNegotiated: true,
        },
      ],
      [
        "a pause",
        {
          durabilityStatus: "paused",
          durabilityStatusNegotiated: true,
          durabilityLegsNegotiated: true,
        },
      ],
    ] as const)("says nothing about home for %s", (_label, status) => {
      const { named } = seed();

      handle.store.setState({ hasFreshCloudSyncStatus: true, ...status });

      for (const key of named) expect(invalidated(key)).toBe(false);
    });
  });

  describe("a read that is active when the home changes", () => {
    /** One observer on `key` whose every request stays out until answered. */
    function mountHeldRead(key: QueryKey) {
      const asked: Array<(answer: GetTaskContextsResponse) => void> = [];
      const waiters: Array<{ count: number; resolve: () => void }> = [];
      const heldQueryFn = (): Promise<GetTaskContextsResponse> =>
        new Promise((resolve) => {
          asked.push(resolve);
          for (const waiter of waiters) {
            if (asked.length >= waiter.count) waiter.resolve();
          }
        });
      const observer = new QueryObserver(queryClient, {
        queryKey: key,
        queryFn: heldQueryFn,
        staleTime: Infinity,
        retry: false,
      });
      const stop = observer.subscribe(() => undefined);
      return {
        asked,
        stop,
        /** Settles once the `count`-th request has been sent. */
        sent: (count: number): Promise<void> =>
          asked.length >= count
            ? Promise.resolve()
            : new Promise<void>((resolve) => {
                waiters.push({ count, resolve });
              }),
      };
    }

    /**
     * Every answer TanStack publishes to the cache, as it is published, so a
     * stale answer that is published and then replaced is still seen.
     */
    function recordPublications() {
      const published: Array<{ key: string; data: GetTaskContextsResponse }> =
        [];
      const waiters: Array<{
        key: string;
        count: number;
        resolve: () => void;
      }> = [];
      const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
        if (event.type !== "updated" || event.action.type !== "success") {
          return;
        }
        const key = JSON.stringify(event.query.queryKey);
        published.push({
          key,
          data: event.action.data as GetTaskContextsResponse,
        });
        const count = published.filter((entry) => entry.key === key).length;
        for (const waiter of waiters) {
          if (waiter.key === key && count >= waiter.count) waiter.resolve();
        }
      });
      return {
        unsubscribe,
        dataFor: (queryKey: QueryKey): GetTaskContextsResponse[] =>
          published
            .filter((entry) => entry.key === JSON.stringify(queryKey))
            .map((entry) => entry.data),
        published: (queryKey: QueryKey, count: number): Promise<void> =>
          published.filter((entry) => entry.key === JSON.stringify(queryKey))
            .length >= count
            ? Promise.resolve()
            : new Promise<void>((resolve) => {
                waiters.push({
                  key: JSON.stringify(queryKey),
                  count,
                  resolve,
                });
              }),
      };
    }

    it("is superseded by a new request, and the answer of the one it replaced is never published, not even transiently", async () => {
      const ownKey = openTaskContextReadKey(HOST_A, USER_ID, EPIC_ID);
      const otherKey = openTaskContextReadKey(HOST_A, USER_ID, OTHER_EPIC);
      const recorder = recordPublications();
      const own = mountHeldRead(ownKey);
      const other = mountHeldRead(otherKey);
      await own.sent(1);
      await other.sent(1);

      handle.store.setState({
        hasFreshCloudSyncStatus: true,
        durabilityStatus: "local",
      });

      // The home moved while the first answer was out: it is asked again.
      await own.sent(2);
      // The other task's first read was not part of it.
      expect(other.asked).toHaveLength(1);

      const stale: GetTaskContextsResponse = {
        tasks: { stale: { status: "unknown", reason: "transport" } },
      };
      const current: GetTaskContextsResponse = {
        tasks: { current: { status: "unknown", reason: "transport" } },
      };
      // The superseded request answers late, and then the new one answers.
      own.asked[0]?.(stale);
      own.asked[1]?.(current);
      await recorder.published(ownKey, 1);
      // The other task's single request answers last: its publication says
      // the late answer above has been dealt with, whichever way.
      other.asked[0]?.(stale);
      await recorder.published(otherKey, 1);
      recorder.unsubscribe();

      // Nothing but the new request's answer was ever published for the task,
      // and it is what the cache holds.
      expect(recorder.dataFor(ownKey)).toEqual([current]);
      expect(queryClient.getQueryData(ownKey)).toEqual(current);
      expect(own.asked).toHaveLength(2);

      // The other task's single request is still the only one, and landed.
      expect(recorder.dataFor(otherKey)).toEqual([stale]);
      expect(other.asked).toHaveLength(1);
      expect(queryClient.getQueryState(otherKey)?.isInvalidated).toBe(false);

      own.stop();
      other.stop();
    });
  });
});
