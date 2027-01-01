import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  recordNegotiatedStreamMethodVersions,
  resetNegotiatedStreamVersions,
} from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import { __resetOriginStreamNotServedForTests } from "@/stores/notifications/origin-stream-not-served";
import { DialFailureLog } from "@traycer-clients/shared/host-transport/remote/dial-failure-log";
import {
  noteDialInitiator,
  readDialInitiator,
  resetDialInitiatorsForTests,
} from "@traycer-clients/shared/host-transport/remote/dial-initiator";
import * as remoteSessions from "@traycer-clients/shared/host-transport/remote/index";
import { dialTraceFor } from "@/lib/host/dial-trace";
import { transportEvidenceRelay } from "@/lib/host/transport-evidence";
import { OtherOriginCopyDeltaStreams } from "@/providers/other-origin-copy-delta-streams";
import {
  OTHER_ORIGIN_FEED_DIAL_LIMIT,
  holdsOtherOriginDial,
  otherOriginDialWaiterCount,
  otherOriginDialsInFlight,
  resetOtherOriginFeedAdmissionForTests,
  subscribeOtherOriginDialAdmission,
} from "@/providers/other-origin-feed-admission";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import * as hostNotifications from "@/stores/notifications/host-notifications-store";

interface TestDemand {
  read: () => string;
  request: () => void;
  release: () => void;
  subscribe: (listener: () => void) => () => void;
}

const harness = vi.hoisted(() => ({
  entries: [] as ReadonlyArray<HostDirectoryEntry>,
  unreachable: new Set<string>(),
  unsupported: new Set<string>(),
  ready: new Set<string>(),
  opened: [] as string[],
  disposed: [] as string[],
  demands: new Map<string, TestDemand>(),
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
  useStreamMethodSupportFor: (client: { hostId: string } | null) =>
    client !== null && harness.unsupported.has(client.hostId)
      ? "unsupported"
      : "unknown",
  useStreamMethodSchemaVersionFor: (client: { hostId: string } | null) =>
    client !== null && harness.unsupported.has(client.hostId)
      ? null
      : { major: 1, minor: 9 },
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
  const streams = new WeakMap<
    HostDirectoryEntry,
    { hostId: string; isReady: () => boolean }
  >();
  return {
    useHostStreamClientBindingWithDemand: (
      target: HostDirectoryEntry | null,
      _auth: unknown,
      demand: TestDemand,
    ) => {
      if (target === null) return null;
      harness.demands.set(target.hostId, demand);
      const transportKey = ownerKey(target, harness.userId);
      if (transportKey === null) return null;
      let client = streams.get(target);
      if (client === undefined) {
        client = {
          hostId: target.hostId,
          isReady: () => harness.ready.has(target.hostId),
        };
        streams.set(target, client);
      }
      return {
        client,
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
  beforeEach(() => {
    vi.spyOn(remoteSessions, "hasReadyRemoteSession").mockImplementation(
      (hostId: string) => harness.ready.has(hostId),
    );
  });
  afterEach(() => {
    cleanup();
    harness.entries = [];
    harness.unreachable.clear();
    harness.unsupported.clear();
    harness.ready.clear();
    harness.opened.length = 0;
    harness.disposed.length = 0;
    harness.demands.clear();
    harness.userId = "user-1";
    resetOtherOriginFeedAdmissionForTests();
    __resetOriginStreamNotServedForTests();
    resetNegotiatedStreamVersions();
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

  it("releases an unsupported binding until a handshake learns the method", async () => {
    const hostId = "no-delta";
    harness.entries = [originEntry(hostId)];
    harness.unsupported.add(hostId);
    watchStreams();
    showCopyDuringOutage();
    const view = render(
      <OtherOriginCopyDeltaStreams servingHostId="serving-host" />,
    );
    const refused = demandFor(hostId);
    expect(harness.opened).toEqual([]);
    expect(otherOriginDialsInFlight()).toBe(0);
    harness.unsupported.clear();
    view.rerender(<OtherOriginCopyDeltaStreams servingHostId="serving-host" />);
    act(() => refused.request());
    expect(otherOriginDialsInFlight()).toBe(0);
    act(() =>
      recordNegotiatedStreamMethodVersions(
        hostId,
        new Map([
          ["host.notifications.feed.subscribe", { major: 1, minor: 9 }],
        ]),
      ),
    );
    await waitFor(() => expect(harness.opened).toEqual([hostId]));
  });

  it("rotates a failed attempt only on release and readmits it after backoff without reopening its stream", async () => {
    const dialIds = [
      "origin-00",
      "origin-01",
      "origin-02",
      "origin-03",
      "origin-04",
    ];
    harness.entries = [
      originEntry("serving-host"),
      ...dialIds.map(originEntry),
    ];
    watchStreams();
    showCopyDuringOutage();
    render(<OtherOriginCopyDeltaStreams servingHostId="serving-host" />);
    await waitFor(() => {
      expect(otherOriginDialsInFlight()).toBe(OTHER_ORIGIN_FEED_DIAL_LIMIT);
      expect(otherOriginDialWaiterCount()).toBe(1);
      expect(timesOpened("origin-00")).toBe(1);
      expect(timesOpened("origin-04")).toBe(0);
    });
    const first = demandFor("origin-00");
    const notesBeforeEvidence = admissionNotes;
    act(() => {
      transportEvidenceRelay.reportDialRefusal(
        "origin-00",
        "attempt-00",
        "remote-relay",
        false,
        null,
      );
    });
    expect(admissionNotes).toBe(notesBeforeEvidence);
    expect(holdsOtherOriginDial("origin-00")).toBe(true);
    expect(otherOriginDialWaiterCount()).toBe(1);

    act(() => first.release());
    await waitFor(() => expect(timesOpened("origin-04")).toBe(1));
    expect(holdsOtherOriginDial("origin-00")).toBe(false);
    expect(holdsOtherOriginDial("origin-04")).toBe(true);
    expect(otherOriginDialWaiterCount()).toBe(0);
    expect(timesOpened("origin-00")).toBe(1);
    expect(harness.disposed).not.toContain("origin-00");

    // The session requests again only when its own backoff has expired.
    act(() => first.request());
    expect(otherOriginDialWaiterCount()).toBe(1);
    expect(holdsOtherOriginDial("origin-00")).toBe(false);
    act(() => demandFor("origin-04").release());
    await waitFor(() => expect(holdsOtherOriginDial("origin-00")).toBe(true));
    expect(otherOriginDialWaiterCount()).toBe(0);
    expect(otherOriginDialsInFlight()).toBe(OTHER_ORIGIN_FEED_DIAL_LIMIT);
    expect(timesOpened("origin-00")).toBe(1);
    expect(timesOpened("origin-04")).toBe(1);
    expect(harness.disposed).toEqual([]);
  });

  it("releases a permit with no waiters and keeps the feed mounted", async () => {
    const dialIds = ["origin-00", "origin-01", "origin-02", "origin-03"];
    harness.entries = [
      originEntry("serving-host"),
      ...dialIds.map(originEntry),
    ];
    watchStreams();
    showCopyDuringOutage();
    render(<OtherOriginCopyDeltaStreams servingHostId="serving-host" />);
    await waitFor(() => {
      expect(harness.opened).toEqual(dialIds);
      expect(otherOriginDialsInFlight()).toBe(OTHER_ORIGIN_FEED_DIAL_LIMIT);
      expect(otherOriginDialWaiterCount()).toBe(0);
    });
    act(() => demandFor("origin-00").release());
    expect(holdsOtherOriginDial("origin-00")).toBe(false);
    expect(otherOriginDialsInFlight()).toBe(OTHER_ORIGIN_FEED_DIAL_LIMIT - 1);
    expect(otherOriginDialWaiterCount()).toBe(0);
    expect(harness.opened).toEqual(dialIds);
    expect(harness.disposed).toEqual([]);
  });

  it("ignores a stale demand release after an account remount", async () => {
    harness.entries = [originEntry("serving-host"), originEntry("origin-00")];
    watchStreams();
    showCopyDuringOutage();
    const oldView = render(
      <OtherOriginCopyDeltaStreams servingHostId="serving-host" />,
    );
    await waitFor(() => expect(holdsOtherOriginDial("origin-00")).toBe(true));
    const oldDemand = demandFor("origin-00");
    oldView.unmount();
    harness.userId = "user-2";
    render(<OtherOriginCopyDeltaStreams servingHostId="serving-host" />);
    await waitFor(() => expect(holdsOtherOriginDial("origin-00")).toBe(true));
    const currentDemand = demandFor("origin-00");
    expect(currentDemand).not.toBe(oldDemand);
    act(() => oldDemand.release());
    expect(holdsOtherOriginDial("origin-00")).toBe(true);
    expect(otherOriginDialsInFlight()).toBe(1);
    act(() => currentDemand.release());
    expect(otherOriginDialsInFlight()).toBe(0);
  });

  it("leaves no holder and no waiter after unmount or when the feed stops wanting a dial", async () => {
    const dialIds = [
      "origin-00",
      "origin-01",
      "origin-02",
      "origin-03",
      "origin-04",
    ];
    harness.entries = [
      originEntry("serving-host"),
      ...dialIds.map(originEntry),
    ];
    watchStreams();
    showCopyDuringOutage();

    const first = render(
      <OtherOriginCopyDeltaStreams servingHostId="serving-host" />,
    );
    await waitFor(() => {
      expect(otherOriginDialsInFlight()).toBe(OTHER_ORIGIN_FEED_DIAL_LIMIT);
      expect(otherOriginDialWaiterCount()).toBe(1);
    });
    // The waiting computer leaves on its own. Its queue entry goes with it,
    // and the four dials keep their slots.
    act(() => {
      harness.entries = [
        originEntry("serving-host"),
        ...dialIds.slice(0, OTHER_ORIGIN_FEED_DIAL_LIMIT).map(originEntry),
      ];
    });
    first.rerender(
      <OtherOriginCopyDeltaStreams servingHostId="serving-host" />,
    );
    expect(otherOriginDialWaiterCount()).toBe(0);
    expect(otherOriginDialsInFlight()).toBe(OTHER_ORIGIN_FEED_DIAL_LIMIT);
    expect(holdsOtherOriginDial("origin-04")).toBe(false);
    first.unmount();
    expect(otherOriginDialsInFlight()).toBe(0);
    expect(otherOriginDialWaiterCount()).toBe(0);

    harness.entries = [
      originEntry("serving-host"),
      ...dialIds.map(originEntry),
    ];
    const second = render(
      <OtherOriginCopyDeltaStreams servingHostId="serving-host" />,
    );
    await waitFor(() => {
      expect(otherOriginDialsInFlight()).toBe(OTHER_ORIGIN_FEED_DIAL_LIMIT);
      expect(otherOriginDialWaiterCount()).toBe(1);
    });
    act(() => {
      harness.unreachable.add("origin-04");
    });
    second.rerender(
      <OtherOriginCopyDeltaStreams servingHostId="serving-host" />,
    );
    expect(otherOriginDialWaiterCount()).toBe(0);
    expect(otherOriginDialsInFlight()).toBe(OTHER_ORIGIN_FEED_DIAL_LIMIT);
    expect(holdsOtherOriginDial("origin-04")).toBe(false);
    act(() => {
      for (const hostId of dialIds) harness.unreachable.add(hostId);
    });
    second.rerender(
      <OtherOriginCopyDeltaStreams servingHostId="serving-host" />,
    );
    expect(otherOriginDialsInFlight()).toBe(0);
    expect(otherOriginDialWaiterCount()).toBe(0);
    for (const hostId of dialIds) {
      expect(holdsOtherOriginDial(hostId)).toBe(false);
    }
  });

  it("after the feed effect ends, a later dial failure for that host is not labelled other-origin-copy-delta", async () => {
    harness.entries = [originEntry("serving-host"), originEntry("origin-00")];
    watchStreams();
    showCopyDuringOutage();
    const view = render(
      <OtherOriginCopyDeltaStreams servingHostId="serving-host" />,
    );
    await waitFor(() => {
      expect(harness.opened).toContain("origin-00");
    });
    expect(readDialInitiator("origin-00")).toBe("other-origin-copy-delta");
    view.unmount();

    const line = dialFailureLine("origin-00");
    expect(line).toContain("initiator=host-stream");
    expect(line).not.toContain("other-origin-copy-delta");
    expect(otherOriginDialsInFlight()).toBe(0);
    expect(otherOriginDialWaiterCount()).toBe(0);
  });

  it("leaves the note a newer owner wrote when the feed effect ends", async () => {
    harness.entries = [originEntry("serving-host"), originEntry("origin-00")];
    watchStreams();
    showCopyDuringOutage();
    const view = render(
      <OtherOriginCopyDeltaStreams servingHostId="serving-host" />,
    );
    await waitFor(() => {
      expect(readDialInitiator("origin-00")).toBe("other-origin-copy-delta");
    });
    noteDialInitiator("origin-00", "explicit-open");
    view.unmount();

    expect(readDialInitiator("origin-00")).toBe("explicit-open");
    const line = dialFailureLine("origin-00");
    expect(line).toContain("initiator=explicit-open");
    expect(line).not.toContain("other-origin-copy-delta");
  });

  it("names an explicit open on the failure line written after its failed attempt is reported, and stops once a dial reaches the computer", () => {
    noteDialInitiator("origin-00", "explicit-open");
    transportEvidenceRelay.reportDialIndeterminate(
      "origin-00",
      "attempt-1",
      "remote-relay",
    );
    expect(dialFailureLine("origin-00")).toContain("initiator=explicit-open");

    transportEvidenceRelay.reportDialSuccess(
      "origin-00",
      "attempt-2",
      "remote-relay",
      undefined,
    );
    expect(dialFailureLine("origin-00")).toContain("initiator=host-stream");
  });
});

function demandFor(hostId: string): TestDemand {
  const demand = harness.demands.get(hostId);
  if (demand === undefined) throw new Error(`No demand for ${hostId}`);
  return demand;
}

function timesOpened(hostId: string): number {
  return harness.opened.filter((openedId) => openedId === hostId).length;
}

/** The real failure line, read the way the session reads a dial's initiator. */
function dialFailureLine(hostId: string): string {
  const warns: string[] = [];
  const log = new DialFailureLog({
    label: `remote session (host ${hostId})`,
    now: () => 1_000,
    repeatIntervalMs: 300_000,
    warn: (message) => {
      warns.push(message);
    },
    info: () => undefined,
    attribution: () => ({
      initiator: dialTraceFor(hostId, "host-stream").dialInitiator(),
      directoryVerdict: "reachable",
      sessionInstance: "a".repeat(16),
    }),
  });
  log.recordFailure({
    cause: "the relay socket closed (code=1006)",
    context: "",
    retryInMs: 1000,
  });
  expect(warns).toHaveLength(1);
  return warns.join("");
}

function watchStreams(): void {
  vi.spyOn(hostNotifications, "openHostNotificationsStream").mockImplementation(
    (_reconnect, _client, _auth, options) => {
      if (options.role.kind === "otherOrigin") {
        harness.opened.push(options.role.hostId);
      }
      return () => {
        if (options.role.kind === "otherOrigin") {
          harness.disposed.push(options.role.hostId);
        }
      };
    },
  );
}

/**
 * How many times the admission store told feeds the slot set moved.
 */
let admissionNotes = 0;
subscribeOtherOriginDialAdmission(() => {
  admissionNotes += 1;
});
