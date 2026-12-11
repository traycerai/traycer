import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { resetDialInitiatorsForTests } from "@traycer-clients/shared/host-transport/remote/dial-initiator";
import * as remoteSessions from "@traycer-clients/shared/host-transport/remote/index";
import { OtherOriginCopyDeltaStreams } from "@/providers/other-origin-copy-delta-streams";
import {
  OTHER_ORIGIN_FEED_DIAL_LIMIT,
  holdsOtherOriginDial,
  otherOriginDialsInFlight,
  resetOtherOriginFeedAdmissionForTests,
  subscribeOtherOriginDialAdmission,
} from "@/providers/other-origin-feed-admission";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import * as hostNotifications from "@/stores/notifications/host-notifications-store";

/**
 * Which other-origin computers are eligible, and which of them already have
 * a ready session. Reachability is per computer so a test can drop one dial
 * and watch the next waiter take the slot.
 */
const harness = vi.hoisted(() => ({
  entries: [] as ReadonlyArray<HostDirectoryEntry>,
  unreachable: new Set<string>(),
  ready: new Set<string>(),
  opened: [] as string[],
  userId: "user-1",
}));

vi.mock("@/lib/host", () => ({
  useHostClient: () => ({
    getRequestContextUserId: () => harness.userId,
    onChange: () => () => undefined,
  }),
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve(null),
  }),
}));

vi.mock("@/lib/host/stream-runtime-context", () => ({
  useStreamMethodSchemaVersionFor: () => ({ major: 1, minor: 9 }),
}));

vi.mock("@/hooks/host/use-host-directory-reading", () => ({
  useHostDirectoryReading: () => ({ entries: harness.entries }),
}));

vi.mock("@/hooks/agent/use-host-reachability", () => ({
  useHostReachability: (hostId: string) => ({
    status: harness.unreachable.has(hostId) ? "unreachable" : "reachable",
  }),
}));

vi.mock("@/hooks/host/use-host-lease", () => ({
  useHostLease: () => null,
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostDirectoryEntryForHostId: (hostId: string) =>
    harness.entries.find((entry) => entry.hostId === hostId) ?? null,
}));

vi.mock("@/hooks/host/use-host-stream-client-for", async () => {
  const { remoteAwareOwnerIdentityKey: ownerKey } =
    await import("@/lib/host/transport-key");
  const streamClient = { kind: "test-stream-client" };
  return {
    useHostStreamClientBindingFor: (target: HostDirectoryEntry | null) => {
      if (target === null) return null;
      const transportKey = ownerKey(target, harness.userId);
      if (transportKey === null) return null;
      return {
        client: streamClient,
        transportKey,
        pin: () => undefined,
        unpin: () => undefined,
      };
    },
  };
});

function originEntry(hostId: string): RemoteHostDirectoryEntry {
  return {
    hostId,
    label: hostId,
    kind: "remote",
    websocketUrl: "wss://relay.example.test/attach",
    version: "2.0.0",
    transportDialability: "dialable",
    publicKey: `pk-${hostId}`,
    pqPublicKey: null,
    relayFuseGrace: false,
    sandbox: null,
    owner: null,
    remoteStatus: {
      connectivity: "connectable",
      viewerReachability: "ok",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "2.0.0",
      lastSeenAt: null,
    },
  };
}

function showCopyDuringOutage(): void {
  useCloudNotificationsStore.getState().applySnapshot({
    rows: [],
    summary: { totalCount: 0, unreadCount: 0, attentionCount: 0 },
    version: 7,
  });
  useCloudNotificationsStore.getState().setConnectionState("reconnecting");
}

describe("other-origin copy-delta feed admission", () => {
  afterEach(() => {
    cleanup();
    harness.entries = [];
    harness.unreachable.clear();
    harness.ready.clear();
    harness.opened.length = 0;
    resetOtherOriginFeedAdmissionForTests();
    resetDialInitiatorsForTests();
    useCloudNotificationsStore.getState().setConnectionState("connected");
    vi.restoreAllMocks();
  });

  it("dials at most four of 30 eligible computers at once, and uses a ready session first without a slot", async () => {
    const readyIds = ["origin-28", "origin-29"];
    const origins = Array.from({ length: 30 }, (_, index) =>
      originEntry(`origin-${String(index).padStart(2, "0")}`),
    );
    harness.ready = new Set(readyIds);
    // Ready computers are last. A queue that ignored a ready session would
    // spend the four slots on the first four and leave these waiting.
    harness.entries = [
      originEntry("serving-host"),
      originEntry(POOL_HOST_ID),
      ...origins,
    ];
    vi.spyOn(remoteSessions, "hasReadyRemoteSession").mockImplementation(
      (hostId: string) => harness.ready.has(hostId),
    );
    vi.spyOn(
      hostNotifications,
      "openHostNotificationsStream",
    ).mockImplementation((_reconnect, _client, _auth, options) => {
      if (options.role.kind === "otherOrigin") {
        harness.opened.push(options.role.hostId);
      }
      return () => undefined;
    });
    let peakDials = 0;
    const stopPeak = subscribeOtherOriginDialAdmission(() => {
      peakDials = Math.max(peakDials, otherOriginDialsInFlight());
    });
    showCopyDuringOutage();

    const view = render(
      <OtherOriginCopyDeltaStreams servingHostId="serving-host" />,
    );
    await waitFor(() => {
      expect(harness.opened).toEqual(expect.arrayContaining([...readyIds]));
      expect(otherOriginDialsInFlight()).toBe(OTHER_ORIGIN_FEED_DIAL_LIMIT);
    });

    const dialing = harness.opened.filter(
      (hostId) => !harness.ready.has(hostId),
    );
    expect(new Set(dialing).size).toBe(OTHER_ORIGIN_FEED_DIAL_LIMIT);
    expect(dialing).toEqual([
      "origin-00",
      "origin-01",
      "origin-02",
      "origin-03",
    ]);
    for (const hostId of readyIds) {
      expect(holdsOtherOriginDial(hostId)).toBe(false);
      expect(harness.opened).toContain(hostId);
    }
    expect(harness.opened).not.toContain("serving-host");
    expect(harness.opened).not.toContain(POOL_HOST_ID);
    expect(peakDials).toBeLessThanOrEqual(OTHER_ORIGIN_FEED_DIAL_LIMIT);

    // One dial ends. A computer that was waiting starts, and the ready
    // sessions still hold no slot.
    const openedBeforeRelease = harness.opened.slice();
    act(() => {
      harness.unreachable.add("origin-00");
    });
    view.rerender(<OtherOriginCopyDeltaStreams servingHostId="serving-host" />);
    await waitFor(() => {
      expect(harness.opened).toContain("origin-04");
    });
    expect(holdsOtherOriginDial("origin-00")).toBe(false);
    expect(otherOriginDialsInFlight()).toBe(OTHER_ORIGIN_FEED_DIAL_LIMIT);
    expect(peakDials).toBeLessThanOrEqual(OTHER_ORIGIN_FEED_DIAL_LIMIT);
    for (const hostId of readyIds) {
      expect(holdsOtherOriginDial(hostId)).toBe(false);
    }
    const startedAfterRelease = harness.opened.filter(
      (hostId) => !openedBeforeRelease.includes(hostId),
    );
    expect(startedAfterRelease).toEqual(["origin-04"]);
    stopPeak();
  });
});
