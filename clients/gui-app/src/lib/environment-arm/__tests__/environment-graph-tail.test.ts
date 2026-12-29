import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetHostConnectionRegistryForTest } from "@traycer-clients/shared/host-client/host-connection-registry";
import {
  armEvent,
  eventsFrame,
  PoolArmClient,
} from "@/hooks/environment/__tests__/arm-pool-test-support";
import {
  attachEnvironmentGraph,
  watchEnvironmentGraph,
} from "@/lib/environment-arm/environment-graph-access";
import {
  createEnvironmentGraphTail,
  type EnvironmentGraphFrame,
} from "@/lib/environment-arm/environment-graph-tail";
import type { EnvironmentArmStream } from "@/lib/environment-arm/environment-arm-stream";
import { useAuthStore } from "@/stores/auth/auth-store";

const FEED = { epicId: "epic-1", environmentId: "environment-1" };

function signInAs(userId: string | null): void {
  useAuthStore.setState({
    contextMetadata: userId === null ? null : { userId, username: userId },
  });
}

describe("the live tail of a team's feed", () => {
  let pool: PoolArmClient;
  let tail: EnvironmentArmStream;
  let applied: EnvironmentGraphFrame["cursor"];
  const told = {
    onReplaced: vi.fn(),
    onInterrupted: vi.fn(),
    onFailed: vi.fn(),
  };

  function open(): void {
    tail = createEnvironmentGraphTail({
      poolHostId: "pool",
      client: pool,
      feed: FEED,
      readSinceCursor: () => applied,
      appliedThrough: () => applied,
      onFrame: ({ cursor }) => {
        applied = cursor;
      },
      ...told,
    });
    tail.open();
  }

  function bring(eventId: string, ingestVersion: number): void {
    const events = [armEvent(eventId, ingestVersion)];
    pool.armSessions
      .at(-1)
      ?.emit(
        eventsFrame({ ...FEED, generation: 0, events, caughtUp: true }),
        null,
      );
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    pool = new PoolArmClient();
    applied = { ingestVersion: 5, eventId: "event-5" };
    signInAs("user-a");
  });

  afterEach(() => {
    tail.dispose();
    signInAs(null);
    vi.useRealTimers();
    resetHostConnectionRegistryForTest();
  });

  it("opens again from what is applied by then after a close that does not end it", async () => {
    open();
    bring("event-7", 7);

    pool.armSessions[0].refuse("UNAUTHORIZED");
    expect(told.onInterrupted).toHaveBeenCalledExactlyOnceWith(false);
    await vi.advanceTimersByTimeAsync(600_000);

    expect(pool.subscribes.map(({ params }) => params)).toEqual([
      { ...FEED, sinceCursor: { ingestVersion: 5, eventId: "event-5" } },
      { ...FEED, sinceCursor: { ingestVersion: 7, eventId: "event-7" } },
    ]);
    expect(told.onFailed).not.toHaveBeenCalled();
  });

  it("says that it failed when no other stream can follow", async () => {
    open();

    pool.armSessions[0].refuse("INCOMPATIBLE");
    await vi.advanceTimersByTimeAsync(600_000);

    expect(told.onFailed).toHaveBeenCalledTimes(1);
    expect(pool.subscribes).toHaveLength(1);
  });

  it("tells a refusal to all that watch the feed, unless the task was attached since it opened", () => {
    const onRefused = vi.fn();
    const stop = watchEnvironmentGraph(FEED, {
      onRefused,
      onAttached: () => undefined,
    });
    open();
    attachEnvironmentGraph(FEED);
    pool.armSessions[0].forbid();
    expect(onRefused).not.toHaveBeenCalled();

    tail.open();
    pool.armSessions[1].forbid();

    expect(onRefused).toHaveBeenCalledTimes(1);
    expect(told.onFailed).not.toHaveBeenCalled();
    stop();
  });

  it("says nothing to another account of a refusal of the one before", () => {
    const watcher = () => ({ onRefused: vi.fn(), onAttached: () => undefined });
    const [before, now] = [watcher(), watcher()];
    const stops = [watchEnvironmentGraph(FEED, before)];
    open();
    signInAs("user-b");
    stops.push(watchEnvironmentGraph(FEED, now));

    pool.armSessions[0].forbid();

    expect(now.onRefused).not.toHaveBeenCalled();
    stops.forEach((stop) => stop());
  });
});
