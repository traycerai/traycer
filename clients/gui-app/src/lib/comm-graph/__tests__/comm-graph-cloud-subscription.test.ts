import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import type { HostCommunicationGraphCloudFeedEvent } from "@traycer/protocol/host/epic/communication-graph";
import {
  CommGraphCloudSubscriptionManager,
  type CommGraphCloudSubscriptionHandlers,
  type CommGraphCloudSubscriptionOpener,
  type CommGraphCloudSubscriptionRequest,
} from "@/lib/comm-graph/comm-graph-cloud-subscription";
import {
  commGraphFeedOf,
  type CommGraphDirectory,
} from "@/lib/comm-graph/comm-graph-feed";
import {
  commGraphFeedOfRow,
  settledCommGraphFeed,
} from "@/lib/comm-graph/comm-graph-feed-evidence";
import {
  commGraphEventKey,
  commGraphEventsAsOfCursor,
  commGraphCursorForEvent,
} from "@/lib/comm-graph/comm-graph-timeline";
import {
  dropCommGraphRowOpenKeys,
  useCommGraphRowOpenStore,
} from "@/stores/epics/comm-graph-row-open-store";
import { useCommGraphTimelineStore } from "@/stores/epics/comm-graph-timeline-store";
import {
  listedComputer,
  personComputer,
  teamComputer,
} from "./listed-computers";

function cloudEvent(
  overrides: Partial<HostCommunicationGraphCloudFeedEvent>,
): HostCommunicationGraphCloudFeedEvent {
  return {
    eventId: "event-1",
    originHostId: "origin-a",
    originSequence: 7,
    ingestVersion: 10,
    kind: "a2a_message",
    capturedAt: 1_000,
    senderAgentId: "agent-a",
    receiverAgentId: "agent-b",
    responseId: "response-1",
    inReplyTo: null,
    expectReply: true,
    messageText: "hello",
    noticeReason: null,
    originKind: null,
    originChatId: null,
    originRefId: null,
    peerEpicId: null,
    historicalUpload: false,
    ...overrides,
  };
}

/**
 * Every pre-existing case in this file was written against a manager that
 * published synchronously on every applied row - a zero data-commit window
 * keeps that shape, so these cases stay a proof about the merge and the relay
 * bookkeeping, not about the coalescing window, which gets its own describe
 * block below with a real window and fake timers.
 */
function synchronousManager(
  epicId: string,
  opener: CommGraphCloudSubscriptionOpener,
  onRowsPruned: (rowKeys: ReadonlySet<string>) => void,
): CommGraphCloudSubscriptionManager {
  return new CommGraphCloudSubscriptionManager(epicId, opener, onRowsPruned, 0);
}

function recordedOpener(): {
  readonly opener: CommGraphCloudSubscriptionOpener;
  readonly requests: CommGraphCloudSubscriptionRequest[];
} {
  const requests: CommGraphCloudSubscriptionRequest[] = [];
  return {
    requests,
    opener: (request) => {
      requests.push(request);
      return { close: () => undefined };
    },
  };
}

beforeEach(() => {
  useCommGraphRowOpenStore.setState({ openRowKeysByEpicId: {} });
  useCommGraphTimelineStore.setState({ stateByEpicId: {} });
});

describe("CommGraphCloudSubscriptionManager", () => {
  it("normalizes cloud identity and uses one cursor-aware path for snapshots and events", () => {
    const recorded = recordedOpener();
    const manager = synchronousManager(
      "epic-1",
      recorded.opener,
      () => undefined,
    );
    manager.setRelayHostIds(["relay-b"]);
    manager.attach();
    const handlers = recorded.requests[0].handlers;

    handlers.onAvailability("available");
    handlers.onSnapshot([cloudEvent({})], 10, null);
    expect(manager.isInitialHistoryCaughtUp()).toBe(false);
    expect(manager.getSnapshot().initialHistoryCaughtUp).toBe(false);
    handlers.onCaughtUp({ ingestVersion: 10, eventId: "event-1" }, 10);
    expect(manager.isInitialHistoryCaughtUp()).toBe(true);
    expect(manager.getSnapshot().initialHistoryCaughtUp).toBe(true);
    // A changed head/snapshot may replay the retained cursor; it is never a
    // bootstrap replacement and cannot duplicate or clear the first row.
    handlers.onSnapshot(
      [
        cloudEvent({}),
        cloudEvent({
          eventId: "event-2",
          originSequence: 8,
          ingestVersion: 11,
          capturedAt: 2_000,
        }),
      ],
      11,
      null,
    );

    const snapshot = manager.getSnapshot();
    expect(snapshot.events.map((event) => event.eventId)).toEqual([
      "event-1",
      "event-2",
    ]);
    expect(snapshot.events[0]).toMatchObject({
      id: 7,
      hostId: "origin-a",
      timestamp: 1_000,
    });
    expect(commGraphEventKey(snapshot.events[0])).toBe("event-1");
    expect(recorded.requests[0].readSinceCursor()).toEqual({
      ingestVersion: 11,
      eventId: "event-2",
    });

    manager.detach();
    manager.attach();
    expect(recorded.requests[1].readSinceCursor()).toEqual({
      ingestVersion: 11,
      eventId: "event-2",
    });
    recorded.requests[1].handlers.onSnapshot(
      [
        cloudEvent({
          eventId: "event-3",
          originSequence: 9,
          ingestVersion: 12,
          capturedAt: 3_000,
        }),
      ],
      12,
      null,
    );
    expect(manager.getSnapshot().lastArrival).toBeNull();
  });

  it("carries a cross-task row's peerEpicId through onto the normalized event", () => {
    const recorded = recordedOpener();
    const manager = synchronousManager(
      "epic-1",
      recorded.opener,
      () => undefined,
    );
    manager.setRelayHostIds(["relay-b"]);
    manager.attach();
    const handlers = recorded.requests[0].handlers;

    handlers.onAvailability("available");
    handlers.onSnapshot([cloudEvent({ peerEpicId: "epic-peer-1" })], 10, null);

    expect(manager.getSnapshot().events[0]?.peerEpicId).toBe("epic-peer-1");
  });

  it("advances resume progress through a caught-up skipped terminal row", () => {
    const recorded = recordedOpener();
    const manager = synchronousManager(
      "epic-1",
      recorded.opener,
      () => undefined,
    );
    manager.setRelayHostIds(["relay-b"]);
    manager.attach();
    const handlers = recorded.requests[0].handlers;

    handlers.onAvailability("available");
    handlers.onSnapshot([cloudEvent({})], 11, null);
    handlers.onCaughtUp(
      { ingestVersion: 11, eventId: "unrepresentable-row" },
      11,
    );

    expect(manager.isInitialHistoryCaughtUp()).toBe(true);
    expect(recorded.requests[0].readSinceCursor()).toEqual({
      ingestVersion: 11,
      eventId: "unrepresentable-row",
    });
  });

  it("suppresses initial and historical-upload pulses but reports a later live row", () => {
    const recorded = recordedOpener();
    const manager = synchronousManager(
      "epic-1",
      recorded.opener,
      () => undefined,
    );
    manager.setRelayHostIds(["relay-b"]);
    manager.attach();
    const handlers = recorded.requests[0].handlers;

    handlers.onAvailability("available");
    handlers.onSnapshot([cloudEvent({})], 10, null);
    expect(manager.getSnapshot().lastArrival).toBeNull();

    handlers.onEvent(
      cloudEvent({
        eventId: "history-late",
        ingestVersion: 11,
        historicalUpload: true,
      }),
    );
    expect(manager.getSnapshot().lastArrival).toBeNull();

    handlers.onEvent(
      cloudEvent({
        eventId: "live",
        originSequence: 9,
        ingestVersion: 12,
        capturedAt: 3_000,
      }),
    );
    expect(manager.getSnapshot().lastArrival?.eventId).toBe("live");
  });

  it("keeps cloud rows through a transient relay failure - never clears events on a reconnecting status", () => {
    const recorded = recordedOpener();
    const manager = synchronousManager(
      "epic-1",
      recorded.opener,
      () => undefined,
    );
    manager.setRelayHostIds(["relay-a"]);
    manager.attach();
    const handlers = recorded.requests[0].handlers;

    handlers.onAvailability("available");
    handlers.onSnapshot([cloudEvent({ eventId: "cloud-only" })], 10, null);
    expect(manager.getSnapshot().events.map((event) => event.eventId)).toEqual([
      "cloud-only",
    ]);

    handlers.onStatus("reconnecting");

    // The manager holds no local plane to fall back to, and never has since
    // `selectCommGraphAuthoritativeSnapshot` was removed - the retained cloud
    // rows are the only history there is, and a transient relay status must
    // not touch them.
    expect(manager.getAvailability()).toBe("available");
    expect(manager.getSnapshot().events.map((event) => event.eventId)).toEqual([
      "cloud-only",
    ]);
  });

  it("fails over when the preferred relay throws synchronously while dialing", () => {
    const requests: CommGraphCloudSubscriptionRequest[] = [];
    const manager = synchronousManager(
      "epic-1",
      (request) => {
        if (request.hostId === "relay-broken") {
          throw new Error("dial failed");
        }
        requests.push(request);
        return { close: () => undefined };
      },
      () => undefined,
    );

    manager.setRelayHostIds(["relay-broken", "relay-healthy"]);
    manager.attach();

    expect(requests).toHaveLength(1);
    expect(requests[0].hostId).toBe("relay-healthy");
    expect(manager.getSnapshot().hosts[0]?.hostId).toBe("relay-healthy");
  });

  it("keeps the replacement handle when a relay fails synchronously during opening", () => {
    const requests: CommGraphCloudSubscriptionRequest[] = [];
    let staleClosed = false;
    let replacementClosed = false;
    const manager = synchronousManager(
      "epic-1",
      (request) => {
        requests.push(request);
        if (request.hostId === "relay-stale") {
          request.handlers.onStatus("unsupported");
          return {
            close: () => {
              staleClosed = true;
            },
          };
        }
        return {
          close: () => {
            replacementClosed = true;
          },
        };
      },
      () => undefined,
    );

    manager.setRelayHostIds(["relay-stale", "relay-healthy"]);
    manager.attach();

    expect(requests.map((request) => request.hostId)).toEqual([
      "relay-stale",
      "relay-healthy",
    ]);
    expect(staleClosed).toBe(true);
    expect(replacementClosed).toBe(false);

    manager.detach();
    expect(replacementClosed).toBe(true);
  });

  it("retries a rejected relay when its directory readiness changes in place", () => {
    const requests: CommGraphCloudSubscriptionRequest[] = [];
    let shouldFail = true;
    const manager = synchronousManager(
      "epic-1",
      (request) => {
        if (shouldFail) throw new Error("not published yet");
        requests.push(request);
        return { close: () => undefined };
      },
      () => undefined,
    );

    manager.setRelayHostIds(["relay-a"]);
    manager.setRelayReadinessKeys(new Map([["relay-a", "missing-endpoint"]]));
    manager.attach();
    expect(requests).toHaveLength(0);

    shouldFail = false;
    manager.setRelayReadinessKeys(new Map([["relay-a", "available:v2"]]));

    expect(requests).toHaveLength(1);
    expect(requests[0].hostId).toBe("relay-a");
  });

  it("reopens an active relay when its directory readiness rotates", () => {
    const requests: CommGraphCloudSubscriptionRequest[] = [];
    let firstClosed = false;
    const manager = synchronousManager(
      "epic-1",
      (request) => {
        requests.push(request);
        return {
          close: () => {
            if (requests.length === 1) firstClosed = true;
          },
        };
      },
      () => undefined,
    );

    manager.setRelayHostIds(["relay-a"]);
    manager.setRelayReadinessKeys(new Map([["relay-a", "available:v1"]]));
    manager.attach();
    expect(requests).toHaveLength(1);

    manager.setRelayReadinessKeys(new Map([["relay-a", "available:v2"]]));

    expect(firstClosed).toBe(true);
    expect(requests).toHaveLength(2);
    expect(requests[1].hostId).toBe("relay-a");
  });

  it("keeps an active relay open when another host's readiness changes", () => {
    const requests: CommGraphCloudSubscriptionRequest[] = [];
    const close = vi.fn();
    const manager = synchronousManager(
      "epic-1",
      (request) => {
        requests.push(request);
        return { close };
      },
      () => undefined,
    );

    manager.setRelayHostIds(["relay-a", "relay-b"]);
    manager.setRelayReadinessKeys(
      new Map([
        ["relay-a", "available:v1"],
        ["relay-b", "available:v1"],
      ]),
    );
    manager.attach();

    manager.setRelayReadinessKeys(
      new Map([
        ["relay-a", "available:v1"],
        ["relay-b", "available:v2"],
      ]),
    );

    expect(close).not.toHaveBeenCalled();
    expect(requests).toHaveLength(1);
    expect(requests[0].hostId).toBe("relay-a");
  });

  it("retries retained relays after a detached surface reattaches", () => {
    const recorded = recordedOpener();
    const manager = synchronousManager(
      "epic-1",
      recorded.opener,
      () => undefined,
    );
    manager.setRelayHostIds(["relay-a"]);
    manager.attach();
    recorded.requests[0].handlers.onStatus("unsupported");
    expect(manager.getAvailability()).toBe("unsupported");

    manager.detach();
    manager.attach();

    expect(recorded.requests).toHaveLength(2);
    expect(recorded.requests[1].hostId).toBe("relay-a");
  });

  it("revokes established cloud authority when every relay is incompatible", () => {
    const recorded = recordedOpener();
    const manager = synchronousManager(
      "epic-1",
      recorded.opener,
      () => undefined,
    );
    manager.setRelayHostIds(["relay-a"]);
    manager.attach();
    recorded.requests[0].handlers.onAvailability("available");

    recorded.requests[0].handlers.onStatus("unsupported");

    expect(manager.getAvailability()).toBe("unsupported");
  });

  it.each(["unreachable", "denied"] as const)(
    "fails over a %s relay without losing established cloud authority",
    (status) => {
      const recorded = recordedOpener();
      const manager = synchronousManager(
        "epic-1",
        recorded.opener,
        () => undefined,
      );
      manager.setRelayHostIds(["relay-a", "relay-b"]);
      manager.attach();
      recorded.requests[0].handlers.onAvailability("available");
      recorded.requests[0].handlers.onStatus(status);

      expect(manager.getAvailability()).toBe("available");
      expect(recorded.requests).toHaveLength(2);
      expect(recorded.requests[1].hostId).toBe("relay-b");
    },
  );

  it("fails over when a relay remains reconnecting past the bounded deadline", () => {
    vi.useFakeTimers();
    const recorded = recordedOpener();
    const manager = synchronousManager(
      "epic-1",
      recorded.opener,
      () => undefined,
    );
    try {
      manager.setRelayHostIds(["relay-a", "relay-b"]);
      manager.attach();
      recorded.requests[0].handlers.onAvailability("available");
      recorded.requests[0].handlers.onStatus("reconnecting");

      vi.advanceTimersByTime(14_999);
      expect(recorded.requests).toHaveLength(1);

      vi.advanceTimersByTime(1);
      expect(manager.getAvailability()).toBe("available");
      expect(recorded.requests).toHaveLength(2);
      expect(recorded.requests[1].hostId).toBe("relay-b");
    } finally {
      manager.dispose();
      vi.useRealTimers();
    }
  });

  it("starts a new bounded relay cycle after every retryable candidate times out", () => {
    vi.useFakeTimers();
    const recorded = recordedOpener();
    const manager = synchronousManager(
      "epic-1",
      recorded.opener,
      () => undefined,
    );
    try {
      manager.setRelayHostIds(["relay-a", "relay-b"]);
      manager.attach();
      recorded.requests[0].handlers.onAvailability("available");
      recorded.requests[0].handlers.onStatus("reconnecting");

      vi.advanceTimersByTime(15_000);
      expect(recorded.requests[1].hostId).toBe("relay-b");
      recorded.requests[1].handlers.onStatus("reconnecting");

      vi.advanceTimersByTime(15_000);
      expect(recorded.requests).toHaveLength(3);
      expect(recorded.requests[2].hostId).toBe("relay-a");
      expect(manager.getAvailability()).toBe("available");
    } finally {
      manager.dispose();
      vi.useRealTimers();
    }
  });

  it("projects a cloud feed status to every origin host", () => {
    const recorded = recordedOpener();
    const manager = synchronousManager(
      "epic-1",
      recorded.opener,
      () => undefined,
    );
    manager.setOriginHostIds(["origin-a", "origin-b"]);
    manager.setRelayHostIds(["relay-a"]);
    manager.attach();
    recorded.requests[0].handlers.onStatus("reconnecting");

    expect(manager.getSnapshot().hosts).toEqual([
      expect.objectContaining({ hostId: "origin-a", status: "reconnecting" }),
      expect.objectContaining({ hostId: "origin-b", status: "reconnecting" }),
    ]);
  });

  it("publishes a denied last relay as unreachable", () => {
    const recorded = recordedOpener();
    const manager = synchronousManager(
      "epic-1",
      recorded.opener,
      () => undefined,
    );
    manager.setOriginHostIds(["origin-a"]);
    manager.setRelayHostIds(["relay-a"]);
    manager.attach();
    recorded.requests[0].handlers.onStatus("denied");

    expect(manager.getSnapshot().hosts).toEqual([
      expect.objectContaining({ hostId: "origin-a", status: "unreachable" }),
    ]);
    expect(recorded.requests).toHaveLength(1);
  });

  /**
   * A manager attached through `relay-a`, then `relay-b`, publishing at once,
   * told `directory` before it opened a stream.
   */
  function attachedManager(directory: CommGraphDirectory): {
    readonly manager: CommGraphCloudSubscriptionManager;
    readonly requests: CommGraphCloudSubscriptionRequest[];
    readonly prunedRowKeys: string[];
  } {
    const recorded = recordedOpener();
    const prunedRowKeys: string[] = [];
    const manager = synchronousManager("epic-1", recorded.opener, (rowKeys) =>
      prunedRowKeys.push(...rowKeys),
    );
    manager.setDirectory(directory);
    manager.setRelayHostIds(["relay-a", "relay-b"]);
    manager.attach();
    return { manager, requests: recorded.requests, prunedRowKeys };
  }

  function heldIds(
    manager: CommGraphCloudSubscriptionManager,
  ): ReadonlyArray<string | undefined> {
    return manager.getSnapshot().events.map((event) => event.eventId);
  }

  function feedsOf(
    manager: CommGraphCloudSubscriptionManager,
  ): ReadonlyArray<string | null> {
    return manager.getLog().evidence.runs.map((run) => run.feed);
  }

  it("settles up to a deletion boundary or a caught-up head, and never goes back", () => {
    const { manager, requests } = attachedManager(undefined);
    const { handlers } = requests[0];
    const version = () => manager.getLog().evidence.version;
    expect(version()).toBe(0);

    handlers.onSnapshot([], 9, 7);
    expect(version()).toBe(6);
    handlers.onCaughtUp(null, 12);
    expect(version()).toBe(12);

    handlers.onSnapshot([], 12, 3);
    expect(version()).toBe(12);
    handlers.onCaughtUp(null, 5);
    expect(version()).toBe(12);
    manager.detach();
    expect(version()).toBe(12);
    manager.attach();
    expect(version()).toBe(12);
  });

  it("settles to just below its newest row's version, and never lower", () => {
    const { manager, requests } = attachedManager(undefined);
    const { handlers } = requests[0];
    const version = () => manager.getLog().evidence.version;

    handlers.onSnapshot([cloudEvent({ ingestVersion: 9 })], 9, null);
    expect(version()).toBe(8);
    handlers.onEvent(cloudEvent({ eventId: "event-2", ingestVersion: 14 }));
    expect(version()).toBe(13);

    handlers.onCaughtUp(null, 14);
    handlers.onEvent(cloudEvent({ eventId: "event-3", ingestVersion: 14 }));
    expect(version()).toBe(14);
  });

  it.each([
    {
      frame: "a deletion boundary",
      bring: (handlers: CommGraphCloudSubscriptionHandlers) => {
        handlers.onSnapshot([], 9, 7);
      },
    },
    {
      frame: "a row",
      bring: (handlers: CommGraphCloudSubscriptionHandlers) => {
        handlers.onEvent(cloudEvent({ ingestVersion: 9 }));
      },
    },
    {
      frame: "a caught-up",
      bring: (handlers: CommGraphCloudSubscriptionHandlers) => {
        handlers.onCaughtUp(null, 9);
      },
    },
  ])("notes the feed of the computer whose $frame moved it", ({ bring }) => {
    const { manager, requests } = attachedManager([personComputer("relay-a")]);

    bring(requests[0].handlers);

    expect(feedsOf(manager)).toEqual(["person"]);
  });

  it("notes a later computer's feed only once its frame moves the cursor or the version", () => {
    const { manager, requests } = attachedManager([
      personComputer("relay-a"),
      teamComputer("relay-b", "launch"),
    ]);
    requests[0].handlers.onEvent(cloudEvent({ ingestVersion: 9 }));
    requests[0].handlers.onCaughtUp(null, 12);
    const before = manager.getLog().evidence;
    requests[0].handlers.onStatus("unreachable");
    const { handlers } = requests[1];

    handlers.onSnapshot([cloudEvent({ ingestVersion: 9 })], 9, null);
    handlers.onCaughtUp(null, 12);
    expect(manager.getLog().evidence).toBe(before);
    handlers.onCaughtUp(null, 13);

    expect(feedsOf(manager)).toEqual(["person", "team:launch"]);
    expect(manager.getLog().evidence.version).toBe(13);
    // What was handed out before does not change under its holder.
    expect(before.runs).toHaveLength(1);
  });

  it("publishes what it knows of the feed together, with the rows", () => {
    vi.useFakeTimers();
    const recorded = recordedOpener();
    const manager = new CommGraphCloudSubscriptionManager(
      "epic-1",
      recorded.opener,
      () => undefined,
      1_000,
    );
    try {
      manager.setDirectory([personComputer("relay-a")]);
      manager.setRelayHostIds(["relay-a"]);
      manager.attach();
      const before = manager.getLog();

      recorded.requests[0].handlers.onSnapshot([], 9, 7);
      expect(manager.getLog()).toBe(before);
      vi.advanceTimersByTime(1_000);

      expect(manager.getLog().evidence).toEqual({
        version: 6,
        runs: [{ feed: "person", after: null }],
        deletedBelow: new Map([["person", 7]]),
      });
    } finally {
      manager.dispose();
      vi.useRealTimers();
    }
  });

  it("keeps what was read before a computer changed owners under the feed it was read from", () => {
    const { manager, requests } = attachedManager([
      teamComputer("relay-a", "launch"),
    ]);
    requests[0].handlers.onEvent(cloudEvent({ ingestVersion: 9 }));

    manager.setDirectory([personComputer("relay-a")]);

    expect(settledCommGraphFeed(manager.getLog().evidence)).toBe("team:launch");
  });

  it("ends the turn of a computer that has changed owners, and goes on in the next", () => {
    const { manager, requests } = attachedManager([
      teamComputer("relay-a", "launch"),
    ]);
    requests[0].handlers.onEvent(cloudEvent({ ingestVersion: 9 }));

    manager.setDirectory([personComputer("relay-a")]);
    // The list of computers is read again and again while a turn goes on, and
    // can be without its owner for a while.
    manager.setDirectory([personComputer("relay-a")]);
    manager.setDirectory(undefined);
    manager.setDirectory([personComputer("relay-a")]);

    expect(requests).toHaveLength(2);
    requests[0].handlers.onEvent(
      cloudEvent({ eventId: "event-2", ingestVersion: 12 }),
    );
    expect(requests[1].readSinceCursor()).toEqual({
      ingestVersion: 9,
      eventId: "event-1",
    });
    requests[1].handlers.onEvent(
      cloudEvent({ eventId: "event-3", ingestVersion: 14, capturedAt: 2_000 }),
    );
    const { events, evidence } = manager.getLog();
    expect(events.map((row) => commGraphFeedOfRow(evidence, row))).toEqual([
      "team:launch",
      "person",
    ]);
    expect(settledCommGraphFeed(evidence)).toBeNull();
  });

  it("deletes no row of another feed than the boundary's, and settles nothing once it has one", () => {
    const { manager, requests } = attachedManager([
      personComputer("relay-a"),
      teamComputer("relay-b", "launch"),
    ]);
    requests[0].handlers.onEvent(cloudEvent({ ingestVersion: 100 }));
    requests[0].handlers.onCaughtUp(null, 120);
    expect(settledCommGraphFeed(manager.getLog().evidence)).toBe("person");

    requests[0].handlers.onStatus("unreachable");
    requests[1].handlers.onSnapshot([], 105, 105);

    expect(heldIds(manager)).toEqual(["event-1"]);
    expect(settledCommGraphFeed(manager.getLog().evidence)).toBeNull();

    requests[1].handlers.onEvent(
      cloudEvent({ eventId: "event-2", ingestVersion: 125 }),
    );
    requests[1].handlers.onSnapshot([], 126, 126);
    expect(heldIds(manager)).toEqual(["event-1"]);
  });

  it("keeps the news when only older rows are deleted", () => {
    const { manager, requests } = attachedManager([personComputer("relay-a")]);
    const { handlers } = requests[0];
    handlers.onSnapshot([cloudEvent({ ingestVersion: 9 })], 9, null);
    handlers.onEvent(
      cloudEvent({ eventId: "event-2", ingestVersion: 12, capturedAt: 2_000 }),
    );

    handlers.onSnapshot([], 12, 10);

    expect(heldIds(manager)).toEqual(["event-2"]);
    expect(manager.getSnapshot().lastArrival?.eventId).toBe("event-2");
  });

  it("deletes the rows of a stream whose feed is not known below its own boundary", () => {
    const { manager, requests } = attachedManager(undefined);
    requests[0].handlers.onEvent(cloudEvent({ ingestVersion: 9 }));

    requests[0].handlers.onSnapshot([], 12, 10);

    expect(heldIds(manager)).toEqual([]);
  });

  describe("a history that was read before its computer's owner was known", () => {
    const rows = (...numbers: ReadonlyArray<number>) =>
      numbers.map((number) =>
        cloudEvent({
          eventId: `event-${String(number)}`,
          ingestVersion: number,
          capturedAt: number * 1_000,
        }),
      );

    /** Relay A has brought rows 1 to 3, all there was, with no owner named. */
    function readEarly() {
      const attached = attachedManager(undefined);
      const { handlers } = attached.requests[0];
      handlers.onSnapshot(rows(1, 2, 3), 3, null);
      handlers.onCaughtUp(null, 3);
      return attached;
    }

    it.each([
      { owner: "the person", computer: personComputer("relay-a") },
      { owner: "a team", computer: teamComputer("relay-a", "launch") },
    ])(
      "is read again from the start once the owner is named, $owner, with its rows on screen until then",
      ({ computer }) => {
        const { manager, requests, prunedRowKeys } = readEarly();
        expect(feedsOf(manager)).toEqual([null]);

        manager.setDirectory([computer]);

        expect(requests).toHaveLength(2);
        expect(requests[1].readSinceCursor()).toBeNull();
        expect(heldIds(manager)).toEqual(["event-1", "event-2", "event-3"]);

        // Row 2 has another place in this feed. Row 1 is not in it.
        const { handlers } = requests[1];
        handlers.onSnapshot(
          [{ ...rows(2)[0], ingestVersion: 7 }, ...rows(8)],
          9,
          null,
        );
        const { events, standIns } = manager.getLog();
        expect(events.map((row) => row.ingestVersion)).toEqual([7, 8]);
        expect(standIns.map((row) => row.eventId)).toEqual([
          "event-1",
          "event-3",
        ]);
        expect(heldIds(manager)).toEqual([
          "event-1",
          "event-2",
          "event-3",
          "event-8",
        ]);
        expect(manager.isInitialHistoryCaughtUp()).toBe(true);
        expect(prunedRowKeys).toEqual([]);

        handlers.onEvent({ ...rows(3)[0], ingestVersion: 9 });
        handlers.onCaughtUp(null, 9);

        expect(heldIds(manager)).toEqual(["event-2", "event-3", "event-8"]);
        expect(prunedRowKeys).toEqual(["event-1"]);
        expect(settledCommGraphFeed(manager.getLog().evidence)).toBe(
          commGraphFeedOf("relay-a", [computer]),
        );
      },
    );

    it("is read again through the next computer when that one's owner is known", () => {
      const { manager, requests } = readEarly();
      manager.setDirectory([
        listedComputer("relay-a", null),
        personComputer("relay-b"),
      ]);
      expect(requests).toHaveLength(1);

      requests[0].handlers.onStatus("unreachable");

      expect(requests[1].hostId).toBe("relay-b");
      expect(requests[1].readSinceCursor()).toBeNull();
    });

    it("stays through one more computer without an owner, and is read again after that", () => {
      const { manager, requests } = readEarly();
      manager.setDirectory([
        personComputer("relay-a"),
        listedComputer("relay-b", null),
      ]);
      requests[1].handlers.onStatus("unreachable");
      requests[2].handlers.onSnapshot(rows(4), 4, null);
      requests[2].handlers.onCaughtUp(null, 4);
      const all = ["event-1", "event-2", "event-3", "event-4"];
      expect(heldIds(manager)).toEqual(all);

      manager.setDirectory([
        personComputer("relay-a"),
        personComputer("relay-b"),
      ]);

      expect(requests[3].readSinceCursor()).toBeNull();
      requests[3].handlers.onSnapshot(rows(5), 5, null);
      expect(heldIds(manager)).toEqual([...all, "event-5"]);
    });

    it("is drawn from the same rows while none of them moves", () => {
      const { manager, requests } = readEarly();
      manager.setDirectory([personComputer("relay-a")]);
      requests[1].handlers.onSnapshot(rows(1), 3, null);
      const log = manager.getLog();
      const { events } = manager.getSnapshot();

      requests[1].handlers.onStatus("reconnecting");

      expect(manager.getLog()).toBe(log);
      expect(manager.getSnapshot().events).toBe(events);
    });

    it("is read again once a surface opens the feed, when it was closed as the owner was named", () => {
      const { manager, requests } = readEarly();
      manager.detach();
      manager.setDirectory([personComputer("relay-a")]);
      expect(requests).toHaveLength(1);

      manager.attach();

      expect(requests[1].readSinceCursor()).toBeNull();
      expect(heldIds(manager)).toEqual(["event-1", "event-2", "event-3"]);
    });

    it("brings no news as it is read again, and what comes after it is", () => {
      const { manager, requests } = readEarly();
      manager.setDirectory([personComputer("relay-a")]);
      const { handlers } = requests[1];

      handlers.onSnapshot(rows(1), 4, null);
      handlers.onEvent(rows(4)[0]);
      expect(manager.getSnapshot().lastArrival).toBeNull();

      handlers.onEvent(rows(5)[0]);
      expect(manager.getSnapshot().lastArrival?.eventId).toBe("event-5");
    });

    it.each([
      {
        how: "is deleted after it has come again",
        end: (handlers: CommGraphCloudSubscriptionHandlers) => {
          handlers.onSnapshot(rows(1, 2, 3, 4), 4, null);
          handlers.onSnapshot([], 5, 5);
        },
      },
      {
        how: "does not come again",
        end: (handlers: CommGraphCloudSubscriptionHandlers) => {
          handlers.onSnapshot(rows(1, 2, 3), 4, null);
          handlers.onCaughtUp(null, 4);
        },
      },
    ])("has a row that was the news be so no more once it $how", ({ end }) => {
      const { manager, requests } = readEarly();
      requests[0].handlers.onEvent(rows(4)[0]);
      expect(manager.getSnapshot().lastArrival?.eventId).toBe("event-4");
      manager.setDirectory([personComputer("relay-a")]);

      end(requests[1].handlers);

      expect(manager.getSnapshot().lastArrival).toBeNull();
    });

    it("keeps its rows when part of what was read since is of another feed", () => {
      const { manager, requests } = readEarly();
      manager.setDirectory([
        personComputer("relay-a"),
        teamComputer("relay-b", "launch"),
      ]);
      requests[1].handlers.onSnapshot(rows(1), 3, null);
      requests[1].handlers.onStatus("unreachable");

      requests[2].handlers.onSnapshot([], 9, null);
      requests[2].handlers.onCaughtUp(null, 9);

      expect(feedsOf(manager)).toEqual(["person", "team:launch"]);
      expect(heldIds(manager)).toEqual(["event-1", "event-2", "event-3"]);
    });

    it("is not read again when it had brought nothing", () => {
      const { manager, requests } = attachedManager([]);
      const before = manager.getLog();

      manager.setDirectory([personComputer("relay-a")]);
      requests[1].handlers.onCaughtUp(null, 9);

      expect(before.evidence.runs).toEqual([]);
      expect(feedsOf(manager)).toEqual(["person"]);
    });
  });

  it("notes a deletion boundary under its turn's feed, also one that leaves the version", () => {
    const { manager, requests } = attachedManager([
      teamComputer("relay-a", "launch"),
    ]);
    requests[0].handlers.onCaughtUp(null, 12);

    requests[0].handlers.onSnapshot([], 12, 3);

    expect(manager.getLog().evidence.deletedBelow).toEqual(
      new Map([["team:launch", 3]]),
    );
  });

  it("hands out the same log while neither its rows nor what it knows of them change", () => {
    const { manager, requests } = attachedManager([personComputer("relay-a")]);
    requests[0].handlers.onSnapshot([cloudEvent({})], 10, null);
    requests[0].handlers.onCaughtUp(null, 10);
    const log = manager.getLog();

    requests[0].handlers.onStatus("reconnecting");
    requests[0].handlers.onCaughtUp(null, 10);

    expect(manager.getLog()).toBe(log);
  });

  it("keeps duplicate cloud origin sequences independently addressable in playback", () => {
    const recorded = recordedOpener();
    const manager = synchronousManager(
      "epic-1",
      recorded.opener,
      () => undefined,
    );
    manager.setRelayHostIds(["relay-a"]);
    manager.attach();
    const handlers = recorded.requests[0].handlers;
    handlers.onSnapshot(
      [
        cloudEvent({
          eventId: "event-a",
          originSequence: 7,
          capturedAt: 1_000,
        }),
        cloudEvent({
          eventId: "event-b",
          originSequence: 7,
          ingestVersion: 11,
          capturedAt: 1_000,
        }),
      ],
      11,
      null,
    );

    const events = manager.getSnapshot().events;
    expect(
      commGraphEventsAsOfCursor(events, commGraphCursorForEvent(events[0])),
    ).toEqual([events[0]]);
  });

  it("applies an advancing frontier without reconnecting, and forgets the pruned open rows", () => {
    const recorded = recordedOpener();
    const manager = synchronousManager("epic-1", recorded.opener, (rowKeys) =>
      dropCommGraphRowOpenKeys("epic-1", rowKeys),
    );
    manager.setRelayHostIds(["relay-b"]);
    manager.attach();
    const handlers = recorded.requests[0].handlers;
    handlers.onAvailability("available");
    handlers.onSnapshot(
      [
        cloudEvent({ eventId: "below", ingestVersion: 4 }),
        cloudEvent({ eventId: "at", ingestVersion: 5 }),
        cloudEvent({ eventId: "above", ingestVersion: 7 }),
      ],
      7,
      4,
    );
    useCommGraphRowOpenStore.getState().setRowOpen("epic-1", "below", true);
    useCommGraphRowOpenStore.getState().setRowOpen("epic-1", "at", true);
    handlers.onEvent(
      cloudEvent({ eventId: "live-8", ingestVersion: 8, capturedAt: 8_000 }),
    );
    const cursorBefore = recorded.requests[0].readSinceCursor();

    handlers.onSnapshot([], 8, 5);

    expect(manager.getSnapshot().events.map((event) => event.eventId)).toEqual([
      "above",
      "at",
      "live-8",
    ]);
    expect(recorded.requests).toHaveLength(1);
    expect(recorded.requests[0].readSinceCursor()).toEqual(cursorBefore);
    const openRows =
      useCommGraphRowOpenStore.getState().openRowKeysByEpicId["epic-1"];
    expect(openRows?.has("below")).toBe(false);
    expect(openRows?.has("at")).toBe(true);

    handlers.onEvent(
      cloudEvent({ eventId: "live-9", ingestVersion: 9, capturedAt: 9_000 }),
    );
    expect(recorded.requests[0].readSinceCursor()).toEqual({
      ingestVersion: 9,
      eventId: "live-9",
    });
    expect(manager.getSnapshot().lastArrival?.eventId).toBe("live-9");

    handlers.onSnapshot([], 10, 10);
    expect(manager.getSnapshot()).toMatchObject({
      events: [],
      lastArrival: null,
    });
  });

  describe("reconcileRelays", () => {
    function trackedOpener(): {
      readonly opener: CommGraphCloudSubscriptionOpener;
      readonly opens: CommGraphCloudSubscriptionRequest[];
      readonly closeSpyFor: (hostId: string) => Mock;
    } {
      const opens: CommGraphCloudSubscriptionRequest[] = [];
      const closeSpies = new Map<string, Mock>();
      const closeSpyFor = (hostId: string): Mock => {
        const existing = closeSpies.get(hostId);
        if (existing !== undefined) return existing;
        const spy = vi.fn();
        closeSpies.set(hostId, spy);
        return spy;
      };
      return {
        opens,
        closeSpyFor,
        opener: (request) => {
          opens.push(request);
          return { close: closeSpyFor(request.hostId) };
        },
      };
    }

    it("keeps a live incumbent through a pure order change: no close, no open, no timer change", () => {
      vi.useFakeTimers();
      const tracked = trackedOpener();
      const manager = synchronousManager(
        "epic-1",
        tracked.opener,
        () => undefined,
      );
      try {
        manager.reconcileRelays({
          hostIds: ["relay-a", "relay-b"],
          readinessKeys: new Map([
            ["relay-a", "available:v1"],
            ["relay-b", "available:v1"],
          ]),
        });
        manager.attach();
        expect(tracked.opens.map((request) => request.hostId)).toEqual([
          "relay-a",
        ]);

        // The list-equality guard in `reconcileRelays` compares by INDEX
        // (`every((hostId, index) => hostId === this.relayHostIds[index])`),
        // not as sets, so putting "relay-b" first makes `hostIdsUnchanged`
        // false and this call falls through past the early return into the
        // incumbent decision and the trailing `scheduleReconnectingFailover`.
        // The assertions below are therefore about what the KEEP branch does,
        // not about the update being swallowed by the guard.
        manager.reconcileRelays({
          hostIds: ["relay-b", "relay-a"],
          readinessKeys: new Map([
            ["relay-a", "available:v1"],
            ["relay-b", "available:v1"],
          ]),
        });

        // Falsification: delete the
        // `!nextHostIds.includes(incumbentHostId) || changedHostIds.has(incumbentHostId)`
        // condition guarding `closeCurrent()` in `reconcileRelays` (e.g.
        // always close) and this reddens.
        expect(tracked.closeSpyFor("relay-a")).not.toHaveBeenCalled();
        expect(tracked.opens).toHaveLength(1);
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        manager.dispose();
        vi.useRealTimers();
      }
    });

    it("clears only the changed host's verdict on another host's readiness change, keeping the incumbent", () => {
      let rejectRelayB = true;
      const opens: CommGraphCloudSubscriptionRequest[] = [];
      const closeSpies = new Map<string, Mock>();
      const manager = synchronousManager(
        "epic-1",
        (request) => {
          // Recorded BEFORE the throw: a dial that fails is still a dial, and
          // a recorder that skips it turns every "no open" count in this test
          // into a count of SUCCESSFUL opens - which would not notice the
          // manager re-attempting a rejected candidate.
          opens.push(request);
          if (request.hostId === "relay-b" && rejectRelayB) {
            throw new Error("relay-b not ready yet");
          }
          const spy = vi.fn();
          closeSpies.set(request.hostId, spy);
          return { close: spy };
        },
        () => undefined,
      );

      // relay-b is tried first and throws, so relay-a becomes the incumbent
      // and relay-b is left in the rejected set. Both attempts are recorded.
      manager.reconcileRelays({
        hostIds: ["relay-b", "relay-a"],
        readinessKeys: new Map([
          ["relay-b", "available:v1"],
          ["relay-a", "available:v1"],
        ]),
      });
      manager.attach();
      expect(opens.map((request) => request.hostId)).toEqual([
        "relay-b",
        "relay-a",
      ]);

      // relay-b's own readiness key changes; relay-a's is untouched.
      manager.reconcileRelays({
        hostIds: ["relay-b", "relay-a"],
        readinessKeys: new Map([
          ["relay-b", "available:v2"],
          ["relay-a", "available:v1"],
        ]),
      });

      // No close and no dial of ANY kind - the readiness change belongs to a
      // host that is not the incumbent, so nothing is retried yet.
      expect(closeSpies.get("relay-a")).not.toHaveBeenCalled();
      expect(opens).toHaveLength(2);

      // Positive control proving relay-b's rejected verdict was actually
      // cleared (not merely "incumbent untouched"): force relay-a to fail and
      // confirm relay-b - previously rejected - is now retried. relay-a is the
      // SECOND recorded request, since relay-b's failed dial holds index 0.
      rejectRelayB = false;
      opens[1].handlers.onStatus("unreachable");

      // Falsification: delete the per-changed-host
      // `rejectedRelayHostIds.delete(hostId)` / `unsupportedRelayHostIds.delete(hostId)`
      // loop in `reconcileRelays` and this reddens - relay-b stays rejected
      // forever, so `openNextRelay` finds no candidate and no third request is
      // ever issued.
      expect(closeSpies.get("relay-a")).toHaveBeenCalledTimes(1);
      expect(opens.map((request) => request.hostId)).toEqual([
        "relay-b",
        "relay-a",
        "relay-b",
      ]);
    });

    it("reopens onto the new first candidate when the incumbent's own key changes", () => {
      const tracked = trackedOpener();
      const manager = synchronousManager(
        "epic-1",
        tracked.opener,
        () => undefined,
      );
      manager.reconcileRelays({
        hostIds: ["relay-incumbent"],
        readinessKeys: new Map([["relay-incumbent", "available:v1"]]),
      });
      manager.attach();
      expect(tracked.opens.map((request) => request.hostId)).toEqual([
        "relay-incumbent",
      ]);

      manager.reconcileRelays({
        hostIds: ["relay-ahead", "relay-incumbent"],
        readinessKeys: new Map([
          ["relay-ahead", "available:v1"],
          ["relay-incumbent", "available:v2"],
        ]),
      });

      // Falsification: drop the `changedHostIds.has(incumbentHostId)`
      // disjunct from the incumbent close condition in `reconcileRelays` and
      // this reddens - the reopen never happens, so the new head of the list
      // (relay-ahead) is never dialed.
      expect(tracked.opens.map((request) => request.hostId)).toEqual([
        "relay-incumbent",
        "relay-ahead",
      ]);
      expect(tracked.closeSpyFor("relay-incumbent")).toHaveBeenCalledTimes(1);
      expect(tracked.closeSpyFor("relay-ahead")).not.toHaveBeenCalled();
    });

    it("opens exactly one relay - the new first candidate - when the active host is removed and replaced together", () => {
      const tracked = trackedOpener();
      const manager = synchronousManager(
        "epic-1",
        tracked.opener,
        () => undefined,
      );
      manager.reconcileRelays({
        hostIds: ["relay-a", "relay-b"],
        readinessKeys: new Map([
          ["relay-a", "available:v1"],
          ["relay-b", "available:v1"],
        ]),
      });
      manager.attach();
      expect(tracked.opens.map((request) => request.hostId)).toEqual([
        "relay-a",
      ]);

      manager.reconcileRelays({
        hostIds: ["relay-c"],
        readinessKeys: new Map([["relay-c", "available:v1"]]),
      });

      // Falsification: replace the `reconcileRelays` call above with the two
      // setters it supersedes, in the order the hook used to run them -
      // readiness keys FIRST, then host ids:
      //
      //   manager.setRelayReadinessKeys(new Map([["relay-c", "available:v1"]]));
      //   manager.setRelayHostIds(["relay-c"]);
      //
      // This reddens on the close count (relay-a closed twice, not once) and
      // then on the sequence, which becomes `["relay-a", "relay-a",
      // "relay-c"]`. The readiness call runs while the host list is still
      // ["relay-a", "relay-b"], sees the incumbent's own key change
      // ("available:v1" -> absent) and so closes and REDIALS relay-a - a host
      // the caller had already dropped - before the second call closes it
      // again and moves to relay-c. That wasted dial against half-installed
      // state is what "exactly one open" exists to pin.
      expect(tracked.closeSpyFor("relay-a")).toHaveBeenCalledTimes(1);
      expect(tracked.opens.map((request) => request.hostId)).toEqual([
        "relay-a",
        "relay-c",
      ]);
    });

    it("keeps a synchronous unsupported verdict through the same reconcile and opens the next candidate once", () => {
      const opens: CommGraphCloudSubscriptionRequest[] = [];
      const closeSpies = new Map<string, Mock>();
      const manager = synchronousManager(
        "epic-1",
        (request) => {
          opens.push(request);
          const spy = vi.fn();
          closeSpies.set(request.hostId, spy);
          if (request.hostId === "relay-new") {
            request.handlers.onStatus("unsupported");
          }
          return { close: spy };
        },
        () => undefined,
      );
      manager.reconcileRelays({
        hostIds: ["relay-a"],
        readinessKeys: new Map([["relay-a", "available:v1"]]),
      });
      manager.attach();
      expect(opens.map((request) => request.hostId)).toEqual(["relay-a"]);

      manager.reconcileRelays({
        hostIds: ["relay-new", "relay-fallback"],
        readinessKeys: new Map([
          ["relay-new", "available:v1"],
          ["relay-fallback", "available:v1"],
        ]),
      });

      expect(opens.map((request) => request.hostId)).toEqual([
        "relay-a",
        "relay-new",
        "relay-fallback",
      ]);
      // relay-new's stale handle is torn down once its onStatus callback
      // fails over to relay-fallback synchronously, inside the same open.
      expect(closeSpies.get("relay-new")).toHaveBeenCalledTimes(1);
      expect(closeSpies.get("relay-fallback")).not.toHaveBeenCalled();

      // Positive control proving the verdict outlives the reconcile call
      // that set it: fail relay-fallback and confirm relay-new - marked
      // unsupported inside THIS reconcile - is never retried.
      opens[2].handlers.onStatus("unreachable");

      // Falsification: move the per-changed-host verdict-clearing loop in
      // `reconcileRelays` to run AFTER `this.openNextRelay()` instead of
      // before, and this reddens - relay-new's synchronous `unsupported`
      // verdict (set during that same `openNextRelay()` call) would then be
      // wiped by the same reconcile's own clearing pass, so relay-new
      // becomes a candidate again and gets redialed here.
      expect(opens).toHaveLength(3);
    });

    it("arms exactly one failover timer for a reconnecting incumbent once an alternative appears, unmoved by a later reorder or unrelated readiness change", () => {
      vi.useFakeTimers();
      const tracked = trackedOpener();
      const manager = synchronousManager(
        "epic-1",
        tracked.opener,
        () => undefined,
      );
      try {
        manager.reconcileRelays({
          hostIds: ["relay-a"],
          readinessKeys: new Map([["relay-a", "available:v1"]]),
        });
        manager.attach();
        tracked.opens[0].handlers.onStatus("reconnecting");
        // No alternative listed yet: no deadline armed.
        expect(vi.getTimerCount()).toBe(0);

        manager.reconcileRelays({
          hostIds: ["relay-a", "relay-b"],
          readinessKeys: new Map([
            ["relay-a", "available:v1"],
            ["relay-b", "available:v1"],
          ]),
        });
        expect(vi.getTimerCount()).toBe(1);
        expect(tracked.opens).toHaveLength(1);
        expect(tracked.closeSpyFor("relay-a")).not.toHaveBeenCalled();

        vi.advanceTimersByTime(10_000);
        expect(tracked.opens).toHaveLength(1);

        // Pure reorder, same keys - must not restart the budget.
        manager.reconcileRelays({
          hostIds: ["relay-b", "relay-a"],
          readinessKeys: new Map([
            ["relay-a", "available:v1"],
            ["relay-b", "available:v1"],
          ]),
        });
        expect(vi.getTimerCount()).toBe(1);

        vi.advanceTimersByTime(4_000);
        expect(tracked.opens).toHaveLength(1);

        // Unrelated readiness change (relay-b's own key, not the incumbent's)
        // - must also not restart the budget.
        manager.reconcileRelays({
          hostIds: ["relay-b", "relay-a"],
          readinessKeys: new Map([
            ["relay-a", "available:v1"],
            ["relay-b", "available:v2"],
          ]),
        });
        expect(vi.getTimerCount()).toBe(1);

        vi.advanceTimersByTime(999);
        // Total elapsed since the timer armed: 14_999ms - one short of the
        // ORIGINAL deadline. Nothing has fired.
        expect(tracked.opens).toHaveLength(1);

        // Falsification: remove the `this.reconnectingFailoverTimer !== null`
        // early-return guard in `scheduleReconnectingFailover` and this
        // reddens at the FIRST `getTimerCount()` after the reorder, with 2
        // rather than 1. The guard's absence does not restart the existing
        // deadline - nothing clears it - it ADDS a second timer beside it, so
        // each later reconcile leaves another one armed and the host is
        // failed over from a deadline the budget never accounted for.
        vi.advanceTimersByTime(1);
        expect(tracked.opens.map((request) => request.hostId)).toEqual([
          "relay-a",
          "relay-b",
        ]);
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        manager.dispose();
        vi.useRealTimers();
      }
    });

    it("clears an unsupported alternative's verdict and arms the failover timer on its readiness change", () => {
      vi.useFakeTimers();
      const opens: CommGraphCloudSubscriptionRequest[] = [];
      const closeSpies = new Map<string, Mock>();
      // Only the FIRST dial of relay-b reports unsupported. Its later retry
      // (after the incumbent's failover timer fires) must succeed normally,
      // or the test could not tell "retried" from "retried and rejected
      // again" - a real opener's compatibility verdict for a given transport
      // identity does not flip back and forth within one attach cycle.
      let reportRelayBUnsupported = true;
      const manager = synchronousManager(
        "epic-1",
        (request) => {
          opens.push(request);
          const spy = vi.fn();
          closeSpies.set(request.hostId, spy);
          if (request.hostId === "relay-b" && reportRelayBUnsupported) {
            reportRelayBUnsupported = false;
            request.handlers.onStatus("unsupported");
          }
          return { close: spy };
        },
        () => undefined,
      );
      try {
        // relay-b is tried first and marks itself unsupported synchronously,
        // so relay-a becomes the incumbent.
        manager.reconcileRelays({
          hostIds: ["relay-b", "relay-a"],
          readinessKeys: new Map([
            ["relay-b", "available:v1"],
            ["relay-a", "available:v1"],
          ]),
        });
        manager.attach();
        expect(opens.map((request) => request.hostId)).toEqual([
          "relay-b",
          "relay-a",
        ]);

        opens[1].handlers.onStatus("reconnecting");
        // relay-b is rejected AND sticky-unsupported, so it is not a
        // retryable alternative: no deadline armed.
        expect(vi.getTimerCount()).toBe(0);

        // relay-b's own readiness key changes; relay-a's incumbent key does
        // not, so it stays put.
        manager.reconcileRelays({
          hostIds: ["relay-b", "relay-a"],
          readinessKeys: new Map([
            ["relay-b", "available:v2"],
            ["relay-a", "available:v1"],
          ]),
        });

        // Falsification: drop the trailing `scheduleReconnectingFailover`
        // call in `reconcileRelays` and this reddens - clearing relay-b's
        // verdict would make it a valid alternative, but nothing would ever
        // arm the deadline to fail over to it.
        expect(vi.getTimerCount()).toBe(1);
        expect(closeSpies.get("relay-a")).not.toHaveBeenCalled();
        expect(opens).toHaveLength(2);

        vi.advanceTimersByTime(15_000);
        expect(opens.map((request) => request.hostId)).toEqual([
          "relay-b",
          "relay-a",
          "relay-b",
        ]);
      } finally {
        manager.dispose();
        vi.useRealTimers();
      }
    });
  });

  describe("coalesced data commits", () => {
    // Constructed DIRECTLY with a real window - everything else in this file
    // goes through `synchronousManager` so its cases stay a proof about the
    // merge and the relay bookkeeping, never about coalescing timing.
    const WINDOW_MS = 80;

    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    /**
     * One relay, attached and available, with the listener cleared so every
     * case starts counting from zero. `vi.advanceTimersByTime(1000)` before
     * the clear settles the window opened by `onAvailability`'s own commit,
     * so the first push inside a case is always a fresh leading edge.
     */
    function setUp(): {
      readonly manager: CommGraphCloudSubscriptionManager;
      readonly handlers: CommGraphCloudSubscriptionHandlers;
      readonly listener: Mock;
    } {
      const recorded = recordedOpener();
      const manager = new CommGraphCloudSubscriptionManager(
        "epic-1",
        recorded.opener,
        () => undefined,
        WINDOW_MS,
      );
      manager.setRelayHostIds(["relay-b"]);
      manager.attach();
      const listener = vi.fn();
      manager.subscribe(listener);
      const handlers = recorded.requests[0].handlers;
      handlers.onAvailability("available");
      vi.advanceTimersByTime(1_000);
      listener.mockClear();
      return { manager, handlers, listener };
    }

    it("N frames in one window notify exactly twice", () => {
      const { manager, handlers, listener } = setUp();

      // Distinct eventIds, increasing ingestVersion (so every one is
      // accepted), DELIBERATELY out of capturedAt order - the merge sorts by
      // timestamp regardless of arrival or ingest order.
      const events = [
        cloudEvent({ eventId: "e1", ingestVersion: 1, capturedAt: 5_000 }),
        cloudEvent({ eventId: "e2", ingestVersion: 2, capturedAt: 1_000 }),
        cloudEvent({ eventId: "e3", ingestVersion: 3, capturedAt: 4_000 }),
        cloudEvent({ eventId: "e4", ingestVersion: 4, capturedAt: 2_000 }),
        cloudEvent({ eventId: "e5", ingestVersion: 5, capturedAt: 3_000 }),
      ];

      handlers.onEvent(events[0]);
      expect(listener).toHaveBeenCalledTimes(1);
      expect(manager.getSnapshot().events).toHaveLength(1);
      const publishedAfterLeadingEdge = manager.getSnapshot().events;

      for (const event of events.slice(1)) handlers.onEvent(event);

      // Still one call and one row: the published snapshot is unchanged
      // INSIDE the window, however many frames landed.
      expect(listener).toHaveBeenCalledTimes(1);
      expect(manager.getSnapshot().events).toHaveLength(1);
      // Same reference from two `getSnapshot()` calls - `useSyncExternalStore`
      // depends on that identity holding while nothing has actually published.
      expect(manager.getSnapshot().events).toBe(publishedAfterLeadingEdge);

      vi.advanceTimersByTime(WINDOW_MS);

      expect(listener).toHaveBeenCalledTimes(2);
      expect(
        manager.getSnapshot().events.map((event) => event.eventId),
      ).toEqual(["e2", "e4", "e5", "e3", "e1"]);
    });

    it("a frame after a quiet period notifies immediately", () => {
      const { manager, handlers, listener } = setUp();

      handlers.onEvent(
        cloudEvent({ eventId: "e1", ingestVersion: 1, capturedAt: 1_000 }),
      );
      handlers.onEvent(
        cloudEvent({ eventId: "e2", ingestVersion: 2, capturedAt: 2_000 }),
      );
      vi.advanceTimersByTime(WINDOW_MS);
      listener.mockClear();

      vi.advanceTimersByTime(1_000);
      handlers.onEvent(
        cloudEvent({ eventId: "e3", ingestVersion: 3, capturedAt: 3_000 }),
      );

      expect(listener).toHaveBeenCalledTimes(1);
      expect(
        manager.getSnapshot().events.map((event) => event.eventId),
      ).toContain("e3");
    });

    it("a status change mid-window commits immediately with the rows so far and cancels the trailing timer", () => {
      const { manager, handlers, listener } = setUp();

      handlers.onEvent(
        cloudEvent({ eventId: "e1", ingestVersion: 1, capturedAt: 1_000 }),
      );
      expect(listener).toHaveBeenCalledTimes(1);

      handlers.onEvent(
        cloudEvent({ eventId: "e2", ingestVersion: 2, capturedAt: 2_000 }),
      );
      expect(listener).toHaveBeenCalledTimes(1);

      handlers.onStatus("reconnecting");
      expect(listener).toHaveBeenCalledTimes(2);
      const snapshot = manager.getSnapshot();
      expect(snapshot.events.map((event) => event.eventId)).toEqual([
        "e1",
        "e2",
      ]);
      expect(
        snapshot.hosts.every((host) => host.status === "reconnecting"),
      ).toBe(true);

      // The trailing timer armed by the second event was cancelled by the
      // status commit above; nothing is left to publish when it would have
      // fired.
      vi.advanceTimersByTime(WINDOW_MS);
      expect(listener).toHaveBeenCalledTimes(2);
    });

    it("an unchanged status does not notify", () => {
      const { handlers, listener } = setUp();

      handlers.onStatus("live");
      expect(listener).toHaveBeenCalledTimes(1);
      listener.mockClear();

      handlers.onStatus("live");
      handlers.onStatus("live");
      handlers.onStatus("live");
      expect(listener).not.toHaveBeenCalled();

      // Control: a status that actually differs from what was published
      // still notifies, so the zero above is the no-op guard and not a dead
      // status path.
      handlers.onStatus("reconnecting");
      expect(listener).toHaveBeenCalledTimes(1);
    });

    it("the first connecting a fresh relay reports is still published", () => {
      const recorded = recordedOpener();
      const manager = new CommGraphCloudSubscriptionManager(
        "epic-1",
        recorded.opener,
        () => undefined,
        WINDOW_MS,
      );
      manager.setRelayHostIds(["relay-b"]);
      manager.attach();
      const listener = vi.fn();
      manager.subscribe(listener);

      // Before the first status report, nothing has been published for this
      // relay at all - the no-op has to compare against what was PUBLISHED,
      // not against the field `openNextRelay` already set to "connecting".
      expect(
        manager.getSnapshot().hosts.some((host) => host.hostId === "relay-b"),
      ).toBe(false);

      recorded.requests[0].handlers.onStatus("connecting");

      expect(listener).toHaveBeenCalledTimes(1);
      expect(manager.getSnapshot().hosts).toEqual([
        expect.objectContaining({ hostId: "relay-b", status: "connecting" }),
      ]);
    });

    it("live rows landing inside one window pulse once - accepted on purpose", () => {
      const { manager, handlers, listener } = setUp();

      handlers.onSnapshot([], 10, null);
      handlers.onCaughtUp(null, 10);
      vi.advanceTimersByTime(1_000);
      listener.mockClear();

      const first = cloudEvent({
        eventId: "live-11",
        ingestVersion: 11,
        capturedAt: 1_000,
        historicalUpload: false,
      });
      const second = cloudEvent({
        eventId: "live-12",
        ingestVersion: 12,
        capturedAt: 2_000,
        historicalUpload: false,
      });
      const third = cloudEvent({
        eventId: "live-13",
        ingestVersion: 13,
        capturedAt: 3_000,
        historicalUpload: false,
      });

      handlers.onEvent(first);
      expect(manager.getSnapshot().lastArrival?.eventId).toBe("live-11");

      handlers.onEvent(second);
      handlers.onEvent(third);

      vi.advanceTimersByTime(WINDOW_MS);

      // ACCEPTED ON PURPOSE: `lastArrival` holds only the newest arrival, so
      // live rows landing inside one coalesced window pulse once between
      // them - the middle arrival is never itself published as `lastArrival`.
      expect(manager.getSnapshot().lastArrival?.eventId).toBe("live-13");
      expect(listener).toHaveBeenCalledTimes(2);
    });

    it("dispose with a trailing commit pending notifies nobody and does not throw", () => {
      const { manager, handlers, listener } = setUp();

      handlers.onEvent(
        cloudEvent({ eventId: "e1", ingestVersion: 1, capturedAt: 1_000 }),
      );
      handlers.onEvent(
        cloudEvent({ eventId: "e2", ingestVersion: 2, capturedAt: 2_000 }),
      );
      listener.mockClear();

      expect(() => manager.dispose()).not.toThrow();
      expect(() => vi.advanceTimersByTime(WINDOW_MS)).not.toThrow();
      expect(listener).not.toHaveBeenCalled();
    });

    it("a zero window publishes every frame", () => {
      const recorded = recordedOpener();
      const manager = new CommGraphCloudSubscriptionManager(
        "epic-1",
        recorded.opener,
        () => undefined,
        0,
      );
      manager.setRelayHostIds(["relay-b"]);
      manager.attach();
      const listener = vi.fn();
      manager.subscribe(listener);
      const handlers = recorded.requests[0].handlers;
      handlers.onAvailability("available");
      listener.mockClear();

      for (let index = 0; index < 5; index += 1) {
        handlers.onEvent(
          cloudEvent({
            eventId: `zero-${index}`,
            ingestVersion: index + 1,
            capturedAt: (index + 1) * 1_000,
          }),
        );
      }

      expect(listener).toHaveBeenCalledTimes(5);
    });

    it("closes no open row that comes again in the window its history ends in", () => {
      const recorded = recordedOpener();
      const prunedRowKeys: string[] = [];
      const manager = new CommGraphCloudSubscriptionManager(
        "epic-1",
        recorded.opener,
        (rowKeys) => prunedRowKeys.push(...rowKeys),
        WINDOW_MS,
      );
      manager.setRelayHostIds(["relay-b"]);
      manager.attach();
      const again = [cloudEvent({ ingestVersion: 1 })];
      const early = [
        ...again,
        cloudEvent({ eventId: "event-2", ingestVersion: 2 }),
      ];
      recorded.requests[0].handlers.onSnapshot(early, 2, null);
      manager.setDirectory([personComputer("relay-b")]);
      const { handlers } = recorded.requests[1];

      handlers.onSnapshot(again, 2, null);
      handlers.onCaughtUp(null, 2);

      expect(prunedRowKeys).toEqual(["event-2"]);
    });

    it("a frame that prunes rows publishes at once, inside an open window", () => {
      // `setUp()` wires the manager with `() => undefined` as `onRowsPruned`,
      // so this case builds the manager the same way `setUp()` does but with
      // a recording callback instead - the smaller diff, since no other case
      // in this block needs the pruned keys back.
      const recorded = recordedOpener();
      const prunedRowKeyBatches: ReadonlySet<string>[] = [];
      const manager = new CommGraphCloudSubscriptionManager(
        "epic-1",
        recorded.opener,
        (rowKeys) => {
          prunedRowKeyBatches.push(rowKeys);
        },
        WINDOW_MS,
      );
      manager.setRelayHostIds(["relay-b"]);
      manager.attach();
      const listener = vi.fn();
      manager.subscribe(listener);
      const handlers = recorded.requests[0].handlers;
      handlers.onAvailability("available");
      vi.advanceTimersByTime(1_000);
      listener.mockClear();

      const rowA = cloudEvent({ eventId: "a", ingestVersion: 1 });
      handlers.onEvent(rowA);
      expect(listener).toHaveBeenCalledTimes(1);
      const rowAPublished = manager.getSnapshot().events[0];

      const rowB = cloudEvent({ eventId: "b", ingestVersion: 5 });
      handlers.onEvent(rowB);
      // Still one call, and the published snapshot still holds only A - the
      // window is open and the trailing timer is pending. This is what proves
      // the prune below arrives INSIDE an open window rather than after one
      // had already closed on its own.
      expect(listener).toHaveBeenCalledTimes(1);
      expect(
        manager.getSnapshot().events.map((event) => event.eventId),
      ).toEqual(["a"]);

      // Frontier 3: A's ingestVersion (1) is below it and is pruned; B's (5)
      // survives.
      handlers.onSnapshot([], 5, 3);

      // Synchronous, with no timer advanced: the prune commits at once
      // instead of waiting for the trailing timer.
      expect(listener).toHaveBeenCalledTimes(2);
      expect(
        manager.getSnapshot().events.map((event) => event.eventId),
      ).toEqual(["b"]);
      expect(prunedRowKeyBatches).toHaveLength(1);
      expect(prunedRowKeyBatches[0].has(commGraphEventKey(rowAPublished))).toBe(
        true,
      );

      // The prune commit retired the trailing timer armed by row B, so there
      // is nothing left to publish when it would have fired.
      vi.advanceTimersByTime(WINDOW_MS);
      expect(listener).toHaveBeenCalledTimes(2);
    });
  });
});
