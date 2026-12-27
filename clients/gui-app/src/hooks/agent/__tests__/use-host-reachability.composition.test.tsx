/**
 * Composition coverage for `useHostReachability`: fed REAL entries from
 * `hostListItemToDirectoryEntry` — not synthetic `HostDirectoryEntry`
 * literals — through the REAL `useHostDirectoryList` + the mapper the
 * directory service actually uses. This is the layer the previous round's
 * unit tests (mapper alone, hook alone) never composed, which is exactly how
 * a `connectivity: "unknown"` host with an open E2E session shipped as
 * "unreachable" while both halves stayed green in isolation.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type {
  HostConnectivity,
  HostListItem,
} from "@traycer/protocol/host/host-status";
import { hostListItemToDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";

interface DirectoryListener {
  (): void;
}

const directoryRef = vi.hoisted(() => ({
  value: null as {
    list(): Promise<readonly HostDirectoryEntry[]>;
    onChange(listener: DirectoryListener): { dispose(): void };
  } | null,
}));

vi.mock("@/lib/host", () => ({
  useHostBinding: () =>
    directoryRef.value === null ? null : { directory: directoryRef.value },
}));

const readySessionHosts = vi.hoisted(() => ({ value: new Set<string>() }));

// The readiness cache is PUSH now (redesign P4.1): the hook under test
// subscribes via `subscribeRemoteSessionReadiness` instead of polling, so a
// test that only flips `readySessionHosts` and waits produces no event and
// the hook never re-renders. A test-local listener set stands in for the
// cache's own, and every place the old fake-timer tick used to drive a
// re-read now fires this instead.
const readinessListeners = vi.hoisted(() => ({
  value: new Set<() => void>(),
}));

vi.mock(
  "@traycer-clients/shared/host-transport/remote/index",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-transport/remote/index")
      >();
    return {
      ...actual,
      hasReadyRemoteSession: (hostId: string) =>
        readySessionHosts.value.has(hostId),
      subscribeRemoteSessionReadiness: (listener: () => void) => {
        readinessListeners.value.add(listener);
        return () => {
          readinessListeners.value.delete(listener);
        };
      },
    };
  },
);

function fireReadinessChanged(): void {
  for (const listener of [...readinessListeners.value]) {
    listener();
  }
}

import {
  HostDirectoryReadingContext,
  useHostDirectoryReading,
} from "@/hooks/host/use-host-directory-reading";
import { useHostReachability } from "@/hooks/agent/use-host-reachability";

const RELAY_BASE_URL = "wss://relay.example.test/attach";

function listItem(
  hostId: string,
  connectivity: HostConnectivity,
  lastSeenAt: string,
): HostListItem {
  return {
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
      lastSeenAt,
    },
    updatePolicy: "manual",
  };
}

/**
 * A `lastSeenAt` far enough in the past that an `offline` verdict is past the
 * relay-fuse recovery-dial window - the default for these tests, so the
 * fuse-window pair below has to opt IN to recency explicitly.
 */
const STALE_LAST_SEEN = "2026-07-03T11:59:50.000Z";

/** Mirrors the directory service's own projection — a REAL mapped entry. */
function directoryEntry(
  hostId: string,
  connectivity: HostConnectivity,
  lastSeenAt: string,
): HostDirectoryEntry {
  return hostListItemToDirectoryEntry(
    listItem(hostId, connectivity, lastSeenAt),
    RELAY_BASE_URL,
  );
}

function makeDirectory(entries: readonly HostDirectoryEntry[]) {
  const listeners = new Set<DirectoryListener>();
  let waiting = false;
  let snapshot = entries;
  return {
    publish(awaiting: boolean, listed: readonly HostDirectoryEntry[]) {
      waiting = awaiting;
      snapshot = listed;
      for (const listener of listeners) listener();
    },
    listenerCount: () => listeners.size,
    directory: {
      awaitsFirstListing: () => waiting,
      findById: (hostId: string) =>
        snapshot.find((entry) => entry.hostId === hostId) ?? null,
      list: vi.fn(() => Promise.resolve(entries)),
      onChange: (listener: DirectoryListener) => {
        listeners.add(listener);
        return { dispose: () => listeners.delete(listener) };
      },
    },
  };
}

function Panel({ children }: { readonly children: ReactNode }) {
  const reading = useHostDirectoryReading(true);
  return (
    <HostDirectoryReadingContext value={reading}>
      {children}
    </HostDirectoryReadingContext>
  );
}

function wrapper(queryClient: QueryClient) {
  return function Wrapper(props: { readonly children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    );
  };
}

function makeQueryClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

afterEach(() => {
  cleanup();
  directoryRef.value = null;
  readySessionHosts.value = new Set();
  readinessListeners.value.clear();
});

describe("useHostReachability — composed against real hostListItemToDirectoryEntry output", () => {
  it("redraws each of 21 shared rows once when a computer is renamed", async () => {
    const entry = directoryEntry("computer", "connectable", STALE_LAST_SEEN);
    const source = makeDirectory([entry]);
    directoryRef.value = source.directory;
    const rows = Array.from({ length: 21 }, (_, id) => ({
      id,
      draws: vi.fn(),
    }));
    function Row({ draws }: { readonly draws: (label: string) => void }) {
      const { hostLabel } = useHostReachability(entry.hostId);
      draws(hostLabel);
      return <span>{hostLabel}</span>;
    }
    const view = render(
      <Panel>
        {rows.map(({ id, draws }) => (
          <Row key={id} draws={draws} />
        ))}
      </Panel>,
      { wrapper: wrapper(makeQueryClient()) },
    );
    await view.findAllByText(entry.label);
    for (const row of rows) row.draws.mockClear();
    const renamed = [{ ...entry, label: "Renamed computer" }];
    source.directory.list.mockResolvedValue(renamed);
    act(() => source.publish(false, renamed));
    expect(await view.findAllByText("Renamed computer")).toHaveLength(
      rows.length,
    );
    expect(rows.map((row) => row.draws.mock.calls.length)).toEqual(
      rows.map(() => 1),
    );
  });

  it("shares listing changes with rows even when the query still returns the same computers", async () => {
    const entries = [directoryEntry("other", "connectable", STALE_LAST_SEEN)];
    const source = makeDirectory(entries);
    directoryRef.value = source.directory;
    source.publish(true, entries);
    const client = makeQueryClient();
    const { result, unmount } = renderHook(
      () => ({
        listed: useHostReachability("other").status,
        missing: useHostReachability("wanted").status,
      }),
      {
        wrapper: ({ children }) => (
          <QueryClientProvider client={client}>
            <Panel>{children}</Panel>
          </QueryClientProvider>
        ),
      },
    );
    await waitFor(() => expect(result.current.listed).toBe("reachable"));
    expect(result.current.missing).toBe("checking");
    expect(source.listenerCount()).toBe(1);
    act(() => source.publish(false, entries));
    expect(result.current.missing).toBe("unreachable");
    act(() =>
      source.publish(false, [
        ...entries,
        directoryEntry("wanted", "connectable", STALE_LAST_SEEN),
      ]),
    );
    expect(result.current.missing).toBe("checking");
    unmount();
    expect(source.listenerCount()).toBe(0);
  });

  it("does NOT report unreachable for a degraded ('unknown') liveness read", async () => {
    const entry = directoryEntry("host-unknown", "unknown", STALE_LAST_SEEN);
    directoryRef.value = makeDirectory([entry]).directory;
    const queryClient = makeQueryClient();

    const { result } = renderHook(() => useHostReachability("host-unknown"), {
      wrapper: wrapper(queryClient),
    });

    await waitFor(() => {
      expect(result.current.status).not.toBe("checking");
    });
    // The false-Offline-when-blind bug, one layer below the mapper: a blind
    // liveness read is not evidence of death, so the tile keeps rendering
    // live instead of falling back to a dead-tile banner.
    expect(result.current.status).toBe("reachable");
    expect(result.current.unavailability).toBeNull();
  });

  it("reports unreachable with unavailability: 'offline' for a genuinely offline host", async () => {
    const entry = directoryEntry("host-offline", "offline", STALE_LAST_SEEN);
    directoryRef.value = makeDirectory([entry]).directory;
    const queryClient = makeQueryClient();

    const { result } = renderHook(() => useHostReachability("host-offline"), {
      wrapper: wrapper(queryClient),
    });

    await waitFor(() => {
      expect(result.current.status).toBe("unreachable");
    });
    expect(result.current.unavailability).toBe("offline");
  });

  it("a live E2E session outranks an 'offline' cloud verdict — reachable, not unreachable", async () => {
    const entry = directoryEntry(
      "host-offline-but-live",
      "offline",
      STALE_LAST_SEEN,
    );
    directoryRef.value = makeDirectory([entry]).directory;
    readySessionHosts.value = new Set(["host-offline-but-live"]);
    const queryClient = makeQueryClient();

    const { result } = renderHook(
      () => useHostReachability("host-offline-but-live"),
      { wrapper: wrapper(queryClient) },
    );

    await waitFor(() => {
      expect(result.current.status).not.toBe("checking");
    });
    // Firsthand proof of life beats a cloud verdict reached minutes ago
    // through a different leg — this is the tab-open gate named
    // directly ("honours a live session as firsthand proof").
    expect(result.current.status).toBe("reachable");
    expect(result.current.unavailability).toBeNull();
  });

  it("still reports unreachable/offline without a live session, for the same host", async () => {
    // The counterpart to the override above: absent live-session evidence,
    // `offline` still gates the tile. Guards against a broad mock making
    // every host look alive.
    const entry = directoryEntry(
      "host-offline-no-session",
      "offline",
      STALE_LAST_SEEN,
    );
    directoryRef.value = makeDirectory([entry]).directory;
    const queryClient = makeQueryClient();

    const { result } = renderHook(
      () => useHostReachability("host-offline-no-session"),
      { wrapper: wrapper(queryClient) },
    );

    await waitFor(() => {
      expect(result.current.status).toBe("unreachable");
    });
    expect(result.current.unavailability).toBe("offline");
  });

  // P1 paired tests: the same recent `lastSeenAt`, distinguished
  // ONLY by the recovery dial's outcome. Recency alone (the relay-fuse window)
  // must never upgrade `offline` for the dead surface - a host that cleanly
  // detached or crashed a minute ago carries the same recent timestamp as a
  // lease lapse the fuse is riding out.
  it("PAIRED (a): fuse-window offline + recovery dial succeeded (ready session) - reachable", async () => {
    const recentLastSeen = new Date(Date.now() - 60_000).toISOString();
    const entry = directoryEntry(
      "host-fuse-window-live",
      "offline",
      recentLastSeen,
    );
    directoryRef.value = makeDirectory([entry]).directory;
    readySessionHosts.value = new Set(["host-fuse-window-live"]);
    const queryClient = makeQueryClient();

    const { result } = renderHook(
      () => useHostReachability("host-fuse-window-live"),
      { wrapper: wrapper(queryClient) },
    );

    await waitFor(() => {
      expect(result.current.status).not.toBe("checking");
    });
    expect(result.current.status).toBe("reachable");
    expect(result.current.unavailability).toBeNull();
  });

  it("PAIRED (b): fuse-window offline, dial not succeeded (no session) - the dead surface still fires", async () => {
    // Before the P1 correction the fuse window rewrote this `offline` to
    // `indeterminate` from recency alone, suppressing the dead surface, the
    // Clone offer, and the terminal-closed behavior for up to four hours on a
    // genuinely dead host.
    const recentLastSeen = new Date(Date.now() - 60_000).toISOString();
    const entry = directoryEntry(
      "host-fuse-window-dead",
      "offline",
      recentLastSeen,
    );
    directoryRef.value = makeDirectory([entry]).directory;
    const queryClient = makeQueryClient();

    const { result } = renderHook(
      () => useHostReachability("host-fuse-window-dead"),
      { wrapper: wrapper(queryClient) },
    );

    await waitFor(() => {
      expect(result.current.status).toBe("unreachable");
    });
    expect(result.current.unavailability).toBe("offline");
  });

  it("flips to reachable when a fuse-recovery dial becomes ready with NO directory change", async () => {
    // The transition the memo used to miss: a recovery dial succeeding
    // changes NO directory value (the registry row stays `offline` for up to
    // the lease TTL), so a memo keyed only on directory-query state kept
    // returning "unreachable" - a dead surface over a working session. The
    // hook now subscribes to session readiness itself.
    const recentLastSeen = new Date(Date.now() - 60_000).toISOString();
    const entry = directoryEntry("host-late-ready", "offline", recentLastSeen);
    directoryRef.value = makeDirectory([entry]).directory;
    const queryClient = makeQueryClient();

    const { result } = renderHook(
      () => useHostReachability("host-late-ready"),
      {
        wrapper: wrapper(queryClient),
      },
    );

    await waitFor(() => {
      expect(result.current.status).toBe("unreachable");
    });

    // The dial completes: readiness flips, the directory does not. Driving
    // the push notification directly (not a fake-timer tick) is the point of
    // this test post-P4.1 - the hook must react to the cache's own signal.
    readySessionHosts.value.add("host-late-ready");
    fireReadinessChanged();

    await waitFor(() => {
      expect(result.current.status).toBe("reachable");
    });
    expect(result.current.unavailability).toBeNull();
  });

  it("drops back to unreachable when the ready session is lost with NO directory change", async () => {
    // The inverse direction: a session dying is also invisible to the
    // directory query, and a stale "reachable" would keep a live-looking
    // surface on a host whose only proof of life just disappeared.
    const entry = directoryEntry(
      "host-session-lost",
      "offline",
      STALE_LAST_SEEN,
    );
    directoryRef.value = makeDirectory([entry]).directory;
    readySessionHosts.value = new Set(["host-session-lost"]);
    const queryClient = makeQueryClient();

    const { result } = renderHook(
      () => useHostReachability("host-session-lost"),
      { wrapper: wrapper(queryClient) },
    );

    await waitFor(() => {
      expect(result.current.status).toBe("reachable");
    });

    readySessionHosts.value.delete("host-session-lost");
    fireReadinessChanged();

    await waitFor(() => {
      expect(result.current.status).toBe("unreachable");
    });
    expect(result.current.unavailability).toBe("offline");
  });

  it("reports reachable for a connectable host, with no unavailability reason", async () => {
    const entry = directoryEntry("host-online", "connectable", STALE_LAST_SEEN);
    directoryRef.value = makeDirectory([entry]).directory;
    const queryClient = makeQueryClient();

    const { result } = renderHook(() => useHostReachability("host-online"), {
      wrapper: wrapper(queryClient),
    });

    await waitFor(() => {
      expect(result.current.status).toBe("reachable");
    });
    expect(result.current.unavailability).toBeNull();
  });
});
