import { useAuthStore } from "@/stores/auth/auth-store";
import { moveComputer } from "@/components/epic-canvas/__tests__/computer-move-fixture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { AgentActivityCloudSyncStatus } from "@traycer/protocol/host/agent/activity";
import type { StreamConnectionStatus } from "@traycer-clients/shared/host-transport/i-stream-session";
import { useAgentActivityPresenceDegraded } from "@/hooks/agent/use-agent-activity-presence-degraded";
import {
  __resetAgentActivityStoreForTests,
  useAgentActivityStore,
} from "@/stores/agent-activity-store";

const GRACE_MS = 2_000;
const STREAM_GRACE_MS = 2_000;
const CLOUD_GRACE_MS = 15_000;

/**
 * The store is keyed by host. The hook no longer takes one - it resolves the
 * SERVING host itself - so this is both what the writes below key on and what
 * the mocked serving-host entry returns. They must agree, or the hook reads an
 * empty slice and every case degrades to `stream-down`.
 */
const HOST_ID = "host-1";
/**
 * Annotated rather than `"host-1" as string | null` on each field. The
 * assertion form does not survive the lint step: `eslint --fix` runs with
 * `no-unnecessary-type-assertion`, strips both assertions, and the fields
 * narrow to `string` - which then fails the `= null` writes below, and turned
 * a `=== null` comparison into a "types have no overlap" error. An annotation
 * expresses the same widening and is not a fixable offence.
 */
interface HostRouting {
  localHostId: string | null;
  servingHostId: string | null;
}
const hostRouting = vi.hoisted((): HostRouting => ({
  localHostId: "host-1",
  servingHostId: "host-1",
}));

/**
 * Deliberately HOOK-SHAPED, and the `useState` is the whole point rather than
 * incidental detail. The real `useActivityServingHostId` consumes several
 * hooks; a mock that consumes none is invisible to React's hook counter, so a
 * conditional call site would reorder nothing and the transition test below
 * would pass against the very defect it exists to catch. Consuming one real
 * hook restores the property being asserted: call this conditionally and the
 * render throws.
 */
vi.mock("@/hooks/host/use-notifications-serving-host-entry", async () => {
  const { useState } = await import("react");
  return {
    useActivityServingHostId: (): string | null => {
      useState(0);
      return hostRouting.servingHostId;
    },
  };
});

vi.mock("@/hooks/host/use-reactive-local-host-id", () => ({
  useReactiveLocalHostId: () => hostRouting.localHostId,
}));

/**
 * Writes THIS host's slice, creating it on first use. `byEpic` is irrelevant
 * here - the reading under test is the health of the stream, not the union it
 * carried.
 */
function setHostHealth(patch: {
  readonly connectionStatus?: StreamConnectionStatus;
  readonly cloudSyncStatus?: AgentActivityCloudSyncStatus | null;
}): void {
  setHostHealthFor(HOST_ID, patch);
}

function setHostHealthFor(
  hostId: string,
  patch: {
    readonly connectionStatus?: StreamConnectionStatus;
    readonly cloudSyncStatus?: AgentActivityCloudSyncStatus | null;
  },
): void {
  useAgentActivityStore.setState((state) => {
    const current = state.byHost.get(hostId) ?? {
      servedBy: null,
      connectionStatus: "connecting" as StreamConnectionStatus,
      cloudSyncStatus: null,
      byEpic: new Map(),
      stateFrameSeenThisEpoch: false,
      settled: false,
    };
    const next = new Map(state.byHost);
    next.set(hostId, { ...current, ...patch });
    return { byHost: next };
  });
}

describe("useAgentActivityPresenceDegraded", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    __resetAgentActivityStoreForTests();
    hostRouting.localHostId = HOST_ID;
    hostRouting.servingHostId = HOST_ID;
  });

  afterEach(() => {
    __resetAgentActivityStoreForTests();
    vi.useRealTimers();
  });

  it("stays null for the bootstrap 'connecting' status until the grace elapses, then reads 'stream-down'", () => {
    const { result } = renderHook(() => useAgentActivityPresenceDegraded());

    expect(result.current).toBe(null);

    act(() => {
      vi.advanceTimersByTime(GRACE_MS - 1);
    });
    expect(result.current).toBe(null);

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current).toBe("stream-down");
  });

  it("keeps an unrelated computer's stream warning through a task move", () => {
    const { contextMetadata } = useAuthStore.getState();
    useAuthStore.setState({
      contextMetadata: { userId: "viewer", username: "Viewer" },
    });
    try {
      const { result, unmount } = renderHook(() =>
        useAgentActivityPresenceDegraded(),
      );
      act(() => {
        vi.advanceTimersByTime(GRACE_MS);
      });
      moveComputer("other", "viewer", "team");
      expect(result.current).toBe("stream-down");
      const finish = moveComputer(HOST_ID, "viewer", "team");
      expect(result.current).toBeNull();
      finish();
      expect(result.current).toBe("stream-down");
      unmount();
    } finally {
      useAuthStore.setState({ contextMetadata });
    }
  });

  it("flips back to null immediately once the stream reports 'open'", () => {
    const { result } = renderHook(() => useAgentActivityPresenceDegraded());

    act(() => {
      vi.advanceTimersByTime(GRACE_MS);
    });
    expect(result.current).toBe("stream-down");

    act(() => {
      setHostHealth({ connectionStatus: "open" });
    });
    expect(result.current).toBe(null);
  });

  it("survives the local host arriving mid-mount, which a short-circuited serving-host read cannot", () => {
    // The regression: `localHostId ?? useActivityServingHostId()` drops
    // the second hook the instant the first answers, so the hook order changes
    // between these two renders and React throws "Rendered fewer hooks than
    // expected". A booting local host publishing its id IS that edge, and it
    // is reached on every cold start of a local-capable shell - so the defect
    // is a crash on the ordinary path, not a corner case.
    hostRouting.localHostId = null;
    hostRouting.servingHostId = "relay-serving-host";
    const { result, rerender } = renderHook(() =>
      useAgentActivityPresenceDegraded(),
    );

    act(() => {
      setHostHealthFor("relay-serving-host", { connectionStatus: "open" });
    });
    expect(result.current).toBe(null);

    // The local host lands. Both reads must still happen.
    hostRouting.localHostId = "durable-local-host";
    expect(() => {
      rerender();
    }).not.toThrow();

    // Lane 9 item 2 changed what an absent slice means for the SERVING host:
    // right after the rerender above, "durable-local-host" has no slice yet,
    // and "relay-serving-host" still does - so the reason is null (no claim),
    // not "stream-down", until this write creates the new host's own slice.
    // Split from the timer advance below into its own `act`, or the grace
    // effect for the reason this write produces has not committed yet when
    // the fake clock moves - the exact race a combined `act` would hide.
    act(() => {
      setHostHealthFor("durable-local-host", { connectionStatus: "closed" });
    });
    act(() => {
      vi.advanceTimersByTime(GRACE_MS);
    });
    // And the answer moved to the newly-arrived local host, proving the
    // rerender re-resolved rather than merely surviving.
    expect(result.current).toBe("stream-down");
  });

  it("uses the durable local host while the serving entry is absent during a restart", () => {
    hostRouting.localHostId = "durable-local-host";
    hostRouting.servingHostId = null;
    const { result } = renderHook(() => useAgentActivityPresenceDegraded());

    act(() => {
      setHostHealthFor("durable-local-host", { connectionStatus: "closed" });
      vi.advanceTimersByTime(GRACE_MS);
    });

    expect(result.current).toBe("stream-down");
  });

  it("holds 'reconnecting' back for a fresh grace window after being open, then reads 'stream-down'", () => {
    const { result } = renderHook(() => useAgentActivityPresenceDegraded());

    act(() => {
      setHostHealth({ connectionStatus: "open" });
    });
    expect(result.current).toBe(null);

    act(() => {
      setHostHealth({ connectionStatus: "reconnecting" });
    });
    expect(result.current).toBe(null);

    act(() => {
      vi.advanceTimersByTime(GRACE_MS - 1);
    });
    expect(result.current).toBe(null);

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current).toBe("stream-down");
  });

  it("never reads 'stream-down' when a close reopens within the grace window", () => {
    const { result } = renderHook(() => useAgentActivityPresenceDegraded());

    act(() => {
      setHostHealth({ connectionStatus: "open" });
    });
    expect(result.current).toBe(null);

    act(() => {
      setHostHealth({ connectionStatus: "closed" });
    });
    act(() => {
      vi.advanceTimersByTime(GRACE_MS - 1);
    });
    expect(result.current).toBe(null);

    act(() => {
      setHostHealth({ connectionStatus: "open" });
    });
    expect(result.current).toBe(null);

    // The abandoned grace timer from the earlier close must not fire later
    // and flip the reading to 'stream-down' after the stream has already
    // reopened.
    act(() => {
      vi.advanceTimersByTime(GRACE_MS);
    });
    expect(result.current).toBe(null);
  });

  it("holds 'reconnecting' cloudSyncStatus back while open, then reads 'cloud-down' after the grace", () => {
    const { result } = renderHook(() => useAgentActivityPresenceDegraded());

    act(() => {
      setHostHealth({
        connectionStatus: "open",
        cloudSyncStatus: "reconnecting",
      });
    });
    expect(result.current).toBe(null);

    act(() => {
      vi.advanceTimersByTime(CLOUD_GRACE_MS - 1);
    });
    expect(result.current).toBe(null);

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current).toBe("cloud-down");
  });

  it("holds 'disconnected' cloudSyncStatus back while open, then reads 'cloud-down' after the grace", () => {
    const { result } = renderHook(() => useAgentActivityPresenceDegraded());

    act(() => {
      setHostHealth({
        connectionStatus: "open",
        cloudSyncStatus: "disconnected",
      });
    });
    expect(result.current).toBe(null);

    act(() => {
      vi.advanceTimersByTime(CLOUD_GRACE_MS - 1);
    });
    expect(result.current).toBe(null);

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current).toBe("cloud-down");
  });

  it("never reads 'cloud-down' when the cloud link recovers at 14_999ms, one short of the grace", () => {
    const { result } = renderHook(() => useAgentActivityPresenceDegraded());

    act(() => {
      setHostHealth({
        connectionStatus: "open",
        cloudSyncStatus: "reconnecting",
      });
    });
    act(() => {
      vi.advanceTimersByTime(CLOUD_GRACE_MS - 1);
    });
    expect(result.current).toBe(null);

    act(() => {
      setHostHealth({ cloudSyncStatus: "connected" });
    });
    expect(result.current).toBe(null);

    // The abandoned grace timer must not fire later and flip the reading to
    // 'cloud-down' after the cloud link has already recovered.
    act(() => {
      vi.advanceTimersByTime(CLOUD_GRACE_MS);
    });
    expect(result.current).toBe(null);
  });

  it("does not restart the cloud-down grace when 'disconnected' flips to 'reconnecting' - same reason", () => {
    const { result } = renderHook(() => useAgentActivityPresenceDegraded());

    act(() => {
      setHostHealth({
        connectionStatus: "open",
        cloudSyncStatus: "disconnected",
      });
    });
    act(() => {
      vi.advanceTimersByTime(CLOUD_GRACE_MS - 500);
    });
    expect(result.current).toBe(null);

    act(() => {
      setHostHealth({ cloudSyncStatus: "reconnecting" });
    });
    // Still 'cloud-down' both before and after the flip, so the grace timer
    // set for the ORIGINAL entry into 'cloud-down' keeps running rather than
    // restarting.
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(result.current).toBe("cloud-down");
  });

  it("restarts the grace under the new reason when 'cloud-down' flips to 'stream-down' mid-window", () => {
    const { result } = renderHook(() => useAgentActivityPresenceDegraded());

    act(() => {
      setHostHealth({
        connectionStatus: "open",
        cloudSyncStatus: "reconnecting",
      });
    });
    act(() => {
      vi.advanceTimersByTime(CLOUD_GRACE_MS - 500);
    });
    expect(result.current).toBe(null);

    act(() => {
      setHostHealth({ connectionStatus: "closed" });
    });
    // The reason changed from 'cloud-down' to 'stream-down', so the clock
    // restarts under the new reason's (shorter) grace rather than inheriting
    // whatever remained of the old one.
    expect(result.current).toBe(null);

    act(() => {
      vi.advanceTimersByTime(STREAM_GRACE_MS - 1);
    });
    expect(result.current).toBe(null);

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current).toBe("stream-down");
  });

  it("stays null past the grace when open with cloudSyncStatus null - no claim is not degraded", () => {
    const { result } = renderHook(() => useAgentActivityPresenceDegraded());

    act(() => {
      setHostHealth({
        connectionStatus: "open",
        cloudSyncStatus: null,
      });
    });
    expect(result.current).toBe(null);

    act(() => {
      vi.advanceTimersByTime(CLOUD_GRACE_MS);
    });
    expect(result.current).toBe(null);
  });

  it("stays null while open with cloudSyncStatus 'connected'", () => {
    const { result } = renderHook(() => useAgentActivityPresenceDegraded());

    act(() => {
      setHostHealth({
        connectionStatus: "open",
        cloudSyncStatus: "connected",
      });
    });
    expect(result.current).toBe(null);

    act(() => {
      vi.advanceTimersByTime(CLOUD_GRACE_MS);
    });
    expect(result.current).toBe(null);
  });

  it("clears a sustained 'cloud-down' reading immediately once cloudSyncStatus returns to 'connected'", () => {
    const { result } = renderHook(() => useAgentActivityPresenceDegraded());

    act(() => {
      setHostHealth({
        connectionStatus: "open",
        cloudSyncStatus: "reconnecting",
      });
    });
    act(() => {
      vi.advanceTimersByTime(CLOUD_GRACE_MS);
    });
    expect(result.current).toBe("cloud-down");

    act(() => {
      setHostHealth({ cloudSyncStatus: "connected" });
    });
    expect(result.current).toBe(null);
  });

  it("restarts the grace under 'stream-down' when the stream closes during a sustained 'cloud-down'", () => {
    const { result } = renderHook(() => useAgentActivityPresenceDegraded());

    act(() => {
      setHostHealth({
        connectionStatus: "open",
        cloudSyncStatus: "reconnecting",
      });
    });
    act(() => {
      vi.advanceTimersByTime(CLOUD_GRACE_MS);
    });
    expect(result.current).toBe("cloud-down");

    act(() => {
      setHostHealth({ connectionStatus: "closed" });
    });
    // The reason flipped from 'cloud-down' to 'stream-down', which restarts
    // the grace - the reading must clear immediately rather than carry the
    // old sustained value over to the new reason.
    expect(result.current).toBe(null);

    act(() => {
      vi.advanceTimersByTime(GRACE_MS - 1);
    });
    expect(result.current).toBe(null);

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current).toBe("stream-down");
  });

  /**
   * Lane 9 item 2: an absent slice for the SERVING host is two different
   * facts, and reading both as `stream-down` was this hook asserting a down
   * stream that was not down.
   */
  describe("absent slice for the serving host", () => {
    it("stays null past the grace when the sole alternate slice is open and healthy - that slice is OPEN and healthy, so null", () => {
      setHostHealthFor("some-other-host", { connectionStatus: "open" });
      const { result } = renderHook(() => useAgentActivityPresenceDegraded());

      expect(result.current).toBe(null);

      act(() => {
        vi.advanceTimersByTime(GRACE_MS);
      });
      // Before the fix this read 'stream-down': the serving host's OWN slice
      // is absent, but that absence says nothing about the serving host's
      // stream - a stream IS running, and the sole alternate slice is open
      // and healthy, so this reads null.
      expect(result.current).toBe(null);
    });

    it("stays null past the grace when the sole alternate slice is open with cloudSyncStatus 'connected'", () => {
      setHostHealthFor("some-other-host", {
        connectionStatus: "open",
        cloudSyncStatus: "connected",
      });
      const { result } = renderHook(() => useAgentActivityPresenceDegraded());

      expect(result.current).toBe(null);

      act(() => {
        vi.advanceTimersByTime(CLOUD_GRACE_MS);
      });
      expect(result.current).toBe(null);
    });

    it("reads 'stream-down' after the grace when the sole alternate slice is 'closed'", () => {
      setHostHealthFor("some-other-host", { connectionStatus: "closed" });
      const { result } = renderHook(() => useAgentActivityPresenceDegraded());

      expect(result.current).toBe(null);

      act(() => {
        vi.advanceTimersByTime(GRACE_MS);
      });
      // The one stream in the app is down, and this hook must say so even
      // though it is the SERVING host's own slice that is absent.
      expect(result.current).toBe("stream-down");
    });

    it("reads 'stream-down' after the grace when the sole alternate slice is 'connecting'", () => {
      setHostHealthFor("some-other-host", { connectionStatus: "connecting" });
      const { result } = renderHook(() => useAgentActivityPresenceDegraded());

      expect(result.current).toBe(null);

      act(() => {
        vi.advanceTimersByTime(GRACE_MS);
      });
      expect(result.current).toBe("stream-down");
    });

    it("reads 'stream-down' after the grace when the sole alternate slice is 'reconnecting'", () => {
      setHostHealthFor("some-other-host", {
        connectionStatus: "reconnecting",
      });
      const { result } = renderHook(() => useAgentActivityPresenceDegraded());

      expect(result.current).toBe(null);

      act(() => {
        vi.advanceTimersByTime(GRACE_MS);
      });
      expect(result.current).toBe("stream-down");
    });

    it("reads 'cloud-down' after the grace when the sole alternate slice is open with cloudSyncStatus 'reconnecting'", () => {
      setHostHealthFor("some-other-host", {
        connectionStatus: "open",
        cloudSyncStatus: "reconnecting",
      });
      const { result } = renderHook(() => useAgentActivityPresenceDegraded());

      expect(result.current).toBe(null);

      act(() => {
        vi.advanceTimersByTime(CLOUD_GRACE_MS);
      });
      expect(result.current).toBe("cloud-down");
    });

    it("reads 'cloud-down' after the grace when the sole alternate slice is open with cloudSyncStatus 'disconnected'", () => {
      setHostHealthFor("some-other-host", {
        connectionStatus: "open",
        cloudSyncStatus: "disconnected",
      });
      const { result } = renderHook(() => useAgentActivityPresenceDegraded());

      expect(result.current).toBe(null);

      act(() => {
        vi.advanceTimersByTime(CLOUD_GRACE_MS);
      });
      expect(result.current).toBe("cloud-down");
    });

    it("stays null past the grace when there are two or more alternate slices, even if one is unhealthy", () => {
      // Several alternate slices mean a second stream exists, and which one
      // carries this Epic is exactly the caller-supplied identity a future
      // multi-stream world would need - until then there is no single slice
      // to read and no claim to make, regardless of any one alternate's
      // health.
      setHostHealthFor("some-other-host-1", { connectionStatus: "closed" });
      setHostHealthFor("some-other-host-2", { connectionStatus: "open" });
      const { result } = renderHook(() => useAgentActivityPresenceDegraded());

      expect(result.current).toBe(null);

      act(() => {
        vi.advanceTimersByTime(GRACE_MS);
      });
      expect(result.current).toBe(null);

      act(() => {
        vi.advanceTimersByTime(CLOUD_GRACE_MS);
      });
      expect(result.current).toBe(null);
    });

    it("still reads 'stream-down' after the grace when NO host has a slice at all", () => {
      expect(useAgentActivityStore.getState().byHost.size).toBe(0);
      const { result } = renderHook(() => useAgentActivityPresenceDegraded());

      expect(result.current).toBe(null);
      expect(useAgentActivityStore.getState().byHost.size).toBe(0);

      act(() => {
        vi.advanceTimersByTime(GRACE_MS);
      });
      // The store is still completely empty here - the one case an absent
      // slice keeps the pre-fix reading, because nothing has opened a stream
      // anywhere, pre-boot or otherwise.
      expect(useAgentActivityStore.getState().byHost.size).toBe(0);
      expect(result.current).toBe("stream-down");
    });

    it("still reads 'stream-down' when the serving host's OWN slice is present but not open", () => {
      setHostHealthFor(HOST_ID, { connectionStatus: "closed" });
      const { result } = renderHook(() => useAgentActivityPresenceDegraded());

      expect(result.current).toBe(null);

      act(() => {
        vi.advanceTimersByTime(GRACE_MS);
      });
      expect(result.current).toBe("stream-down");
    });
  });
});
