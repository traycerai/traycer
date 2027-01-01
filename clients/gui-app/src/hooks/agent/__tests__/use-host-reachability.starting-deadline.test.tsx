import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { hostListItemToDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { HostLeaseSnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import {
  useHostReachability,
  type HostReachability,
} from "@/hooks/agent/use-host-reachability";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

interface ListState {
  readonly data: readonly HostDirectoryEntry[] | undefined;
  readonly fetchStatus: string;
}

const list = vi.hoisted<{ value: ListState }>(() => ({
  value: { data: [], fetchStatus: "idle" },
}));
const firstListing = vi.hoisted<{ value: boolean; listed: string[] }>(() => ({
  value: false,
  listed: [],
}));

vi.mock("@/hooks/host/use-host-directory-list-query", () => {
  const useHostDirectoryList = () => list.value;
  return {
    useHostDirectoryList,
    useHostDirectoryListQuery: useHostDirectoryList,
  };
});

vi.mock("@/hooks/host/use-host-discovery-concluded", () => ({
  useHostListingUnsettled: (hostId: string) =>
    firstListing.value || firstListing.listed.includes(hostId),
}));

function entry(overrides: Partial<HostDirectoryEntry>): HostDirectoryEntry {
  return {
    hostId: "host-a",
    label: "This Mac",
    kind: "local",
    websocketUrl: "ws://127.0.0.1:55300/rpc",
    version: "1.0.0",
    transportDialability: "dialable",
    ...overrides,
  };
}

/**
 * A REAL remote entry with `connectivity: "unknown"`, mapped through the
 * production `hostListItemToDirectoryEntry` rather than hand-rolled - the
 * `remoteStatus`/`isRemoteHostDirectoryEntry` shape `hostUnavailability`
 * switches on is exactly the thing a synthetic literal risks getting wrong.
 */
function remoteEntryWithConnectivity(
  hostId: string,
  connectivity: "unknown" | "connectable" | "offline",
): HostDirectoryEntry {
  const listItem: HostListItem = {
    hostId,
    displayName: `label-${hostId}`,
    platform: "Ubuntu",
    kind: "personal",
    publicKey: `pk-${hostId}`,
    createdAt: "2026-07-01T12:00:00.000Z",
    status: {
      connectivity,
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "1.4.2",
      lastSeenAt: "2026-07-03T11:59:50.000Z",
    },
    updatePolicy: "manual",
  };
  return hostListItemToDirectoryEntry(
    listItem,
    "wss://relay.example.test/attach",
  );
}

const HOST_STARTING_BUDGET_MS = 15_000;

beforeEach(() => {
  vi.useFakeTimers();
  list.value = { data: [], fetchStatus: "idle" };
  firstListing.value = false;
  firstListing.listed = [];
});

afterEach(() => {
  vi.useRealTimers();
});

// A starting deadline alone cannot justify a persistent terminal closure
// notification. Other verdicts keep their directory basis.
describe("useHostReachability - starting-deadline basis", () => {
  it("keeps an absent computer checking past the starting budget until the first listing answers", () => {
    firstListing.value = true;
    list.value = { data: [], fetchStatus: "idle" };
    const { result, rerender } = renderHook(() =>
      useHostReachability("host-a"),
    );
    expect(result.current.status).toBe("checking");

    act(() => {
      vi.advanceTimersByTime(HOST_STARTING_BUDGET_MS + 1);
    });
    rerender();
    expect(result.current.status).toBe("checking");

    firstListing.value = false;
    list.value = {
      data: [entry({ hostId: "other", kind: "remote" })],
      fetchStatus: "idle",
    };
    rerender();
    expect(result.current.status).toBe("unreachable");
  });

  it("holds a newly listed computer checking while the query rows still lag behind", () => {
    firstListing.listed = ["host-b"];
    list.value = { data: [entry({ hostId: "host-a" })], fetchStatus: "idle" };
    const { result, rerender } = renderHook(() =>
      useHostReachability("host-b"),
    );
    expect(result.current.status).toBe("checking");
    rerender();
    expect(result.current.status).not.toBe("unreachable");

    list.value = {
      data: [
        entry({ hostId: "host-a" }),
        entry({ hostId: "host-b", kind: "remote" }),
      ],
      fetchStatus: "idle",
    };
    firstListing.listed = [];
    rerender();
    expect(result.current.status).toBe("reachable");
  });

  it("falls from host-starting to unreachable at the budget, with unavailability offline and basis starting-deadline", () => {
    list.value = { data: [], fetchStatus: "idle" };
    const { result, rerender } = renderHook(() =>
      useHostReachability("host-a"),
    );
    expect(result.current.status).toBe("host-starting");
    expect(result.current.basis).toBe("directory");

    act(() => {
      vi.advanceTimersByTime(HOST_STARTING_BUDGET_MS - 1);
    });
    rerender();
    expect(result.current.status).toBe("host-starting");

    act(() => {
      vi.advanceTimersByTime(1);
    });
    rerender();
    const fallen: HostReachability = result.current;
    expect(fallen.status).toBe("unreachable");
    expect(fallen.unavailability).toBe("offline");
    expect(fallen.basis).toBe("starting-deadline");
  });

  it("a host that publishes before the budget never falls - the deadline's key clears with the status", () => {
    list.value = { data: [], fetchStatus: "idle" };
    const { result, rerender } = renderHook(() =>
      useHostReachability("host-a"),
    );
    expect(result.current.status).toBe("host-starting");

    act(() => {
      vi.advanceTimersByTime(HOST_STARTING_BUDGET_MS / 2);
    });
    // The host publishes: the directory now lists it as dialable.
    list.value = { data: [entry({})], fetchStatus: "idle" };
    rerender();
    expect(result.current.status).toBe("reachable");
    expect(result.current.basis).toBe("directory");

    // Advancing past what WOULD have been the original deadline must not
    // retroactively flip a now-reachable host to unreachable - the arm that
    // re-checks `directoryVerdict.status !== "host-starting"` before
    // applying the fall is what this asserts.
    act(() => {
      vi.advanceTimersByTime(HOST_STARTING_BUDGET_MS);
    });
    rerender();
    expect(result.current.status).toBe("reachable");
    expect(result.current.basis).toBe("directory");
  });

  it.each([
    [
      "reachable (populated, dialable)",
      { data: [entry({})], fetchStatus: "idle" },
    ],
    [
      "unreachable (host not listed)",
      { data: [entry({ hostId: "other" })], fetchStatus: "idle" },
    ],
    [
      "checking (query in flight)",
      { data: undefined, fetchStatus: "fetching" },
    ],
  ] as const)(
    "every other verdict keeps basis directory: %s",
    (_label, state) => {
      list.value = state;
      const { result } = renderHook(() => useHostReachability("host-a"));
      expect(result.current.basis).toBe("directory");
    },
  );

  // `indeterminate` connectivity means the cloud could not read
  // liveness - we learned NOTHING - and the cost of guessing wrong is
  // asymmetric (`use-host-reachability.ts:150-157`). Guessing dead replaces a
  // working chat with a Clone offer and fires a PERSISTED terminal-closed
  // notification; guessing alive costs one recoverable failed dial. This must
  // never regress into a death claim off a single unreadable liveness probe.
  it("reports reachable, never a death claim, for indeterminate connectivity", () => {
    list.value = {
      data: [remoteEntryWithConnectivity("host-a", "unknown")],
      fetchStatus: "idle",
    };
    const { result } = renderHook(() => useHostReachability("host-a"));
    expect(result.current.status).toBe("reachable");
    expect(result.current.unavailability).toBeNull();
  });
});

/** Publishes host-a's lease the way the selection bridge does. */
function publishLease(
  status: "ready" | "restarting-expected" | "connecting",
): void {
  const lease: HostLeaseSnapshot = { hostId: "host-a", status, dead: null };
  useSelectionAuthorityStore.getState().applyKernelSnapshot({
    attached: true,
    targetHostId: "host-a",
    effectiveHostId: "host-a",
    servingPeer: { kind: "computer", hostId: "host-a" },
    noPeerPresentation: null,
    leases: [lease],
    selectionRevision: 1,
  });
}

/**
 * An announced restart holds the wait on every tile. While the lease says
 * `restarting-expected`, `host-starting` does not fall at the budget, and a
 * directory `offline` reads `host-starting`. The lease's own bounds end the
 * hold, and the budget starts when it stops vouching.
 */
describe("useHostReachability - an expected restart holds the wait", () => {
  afterEach(() => {
    useSelectionAuthorityStore.getState().reset();
  });

  it("retains a reachable verdict across non-offline lease transitions", () => {
    const rows = [remoteEntryWithConnectivity("host-a", "connectable")];
    list.value = { data: rows, fetchStatus: "idle" };
    publishLease("ready");
    const find = vi.spyOn(rows, "find");
    const { result } = renderHook(() => useHostReachability("host-a"));
    const initial = result.current;
    expect(initial.status).toBe("reachable");
    find.mockClear();
    for (const status of [
      "connecting",
      "ready",
      "restarting-expected",
      "ready",
    ] as const) {
      act(() => publishLease(status));
      expect(result.current).toBe(initial);
    }
    expect(find).not.toHaveBeenCalled();
  });

  it("stays host-starting past the budget while the lease says restarting-expected", () => {
    list.value = { data: [], fetchStatus: "idle" };
    publishLease("restarting-expected");
    const { result, rerender } = renderHook(() =>
      useHostReachability("host-a"),
    );

    act(() => {
      vi.advanceTimersByTime(HOST_STARTING_BUDGET_MS * 4);
    });
    rerender();
    expect(result.current.status).toBe("host-starting");
    expect(result.current.basis).toBe("directory");
  });

  it("reads a remote host's directory offline as host-starting inside an episode", () => {
    list.value = {
      data: [remoteEntryWithConnectivity("host-a", "offline")],
      fetchStatus: "idle",
    };
    publishLease("restarting-expected");
    const { result } = renderHook(() => useHostReachability("host-a"));
    expect(result.current).toMatchObject({
      status: "host-starting",
      unavailability: null,
      basis: "directory",
      hostKind: "remote",
    });
  });

  it("still reads the same remote offline as unreachable with no episode", () => {
    list.value = {
      data: [remoteEntryWithConnectivity("host-a", "offline")],
      fetchStatus: "idle",
    };
    const { result } = renderHook(() => useHostReachability("host-a"));
    expect(result.current).toMatchObject({
      status: "unreachable",
      unavailability: "offline",
      basis: "directory",
      hostKind: "remote",
    });
  });

  it("reads a terminal tile's own computer as host-starting, not unreachable, during a local update while the cloud serves", () => {
    list.value = {
      data: [entry({ hostId: "other", kind: "remote" })],
      fetchStatus: "idle",
    };
    const lease: HostLeaseSnapshot = {
      hostId: "host-a",
      status: "restarting-expected",
      dead: null,
    };
    useSelectionAuthorityStore.getState().applyKernelSnapshot({
      attached: true,
      targetHostId: "host-a",
      effectiveHostId: "host-a",
      servingPeer: { kind: "pool" },
      noPeerPresentation: null,
      leases: [lease],
      selectionRevision: 1,
    });
    const { result, rerender } = renderHook(() =>
      useHostReachability("host-a"),
    );
    act(() => {
      vi.advanceTimersByTime(HOST_STARTING_BUDGET_MS * 4);
    });
    rerender();

    expect(result.current.status).toBe("host-starting");
    expect(result.current.basis).toBe("directory");
  });

  it("starts the budget when the lease stops vouching, and falls at its end", () => {
    list.value = { data: [], fetchStatus: "idle" };
    publishLease("restarting-expected");
    const { result, rerender } = renderHook(() =>
      useHostReachability("host-a"),
    );
    act(() => {
      vi.advanceTimersByTime(HOST_STARTING_BUDGET_MS * 2);
    });
    rerender();
    expect(result.current.status).toBe("host-starting");

    act(() => {
      publishLease("connecting");
    });
    rerender();
    act(() => {
      vi.advanceTimersByTime(HOST_STARTING_BUDGET_MS - 1);
    });
    rerender();
    expect(result.current.status).toBe("host-starting");

    act(() => {
      vi.advanceTimersByTime(1);
    });
    rerender();
    expect(result.current).toMatchObject({
      status: "unreachable",
      unavailability: "offline",
      basis: "starting-deadline",
    });
  });
});
