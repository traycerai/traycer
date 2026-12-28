import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostCommunicationGraphCloudFeedEvent } from "@traycer/protocol/host/epic/communication-graph";
import type { CommGraphRelayReconciliation } from "@/lib/comm-graph/comm-graph-cloud-relay";
import {
  CommGraphCloudSubscriptionManager,
  normalizeCloudEvent,
  type CommGraphCloudSubscriptionHandlers,
  type CommGraphCloudSubscriptionOpener,
  type CommGraphCloudSubscriptionRequest,
} from "@/lib/comm-graph/comm-graph-cloud-subscription";
import type { EnvironmentArmGraphHistory } from "@/lib/comm-graph/compose-comm-graph-events";
import type { StretchRead } from "@/lib/comm-graph/held-stretch";
import type { StretchPageAnswer } from "@/lib/comm-graph/held-stretch-page";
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
  personComputer,
  relaysThrough,
  teamComputer,
} from "./listed-computers";
import {
  attachCloudManager,
  cloudPagePorts,
  EMPTY_GRAPH_RESUME,
} from "./cloud-page-ports";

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

/** The person's computers that these cases ask, none of them listed to be yet. */
const KNOWN_RELAYS = {
  ...relaysThrough(
    [
      "relay-a",
      "relay-b",
      "relay-c",
      "relay-ahead",
      "relay-broken",
      "relay-fallback",
      "relay-healthy",
      "relay-incumbent",
      "relay-new",
      "relay-stale",
    ].map(personComputer),
  ),
  hostIds: [],
};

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
  const manager = new CommGraphCloudSubscriptionManager(
    epicId,
    cloudPagePorts(opener),
    onRowsPruned,
    0,
  );
  manager.reconcileRelays(KNOWN_RELAYS);
  return manager;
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

describe("Paged cloud history", () => {
  it("joins the pool tail from the newest page and waits for the picture before publishing", async () => {
    const recorded = recordedOpener();
    const { promise, resolve } = Promise.withResolvers<StretchPageAnswer>();
    const older = Promise.withResolvers<StretchPageAnswer>();
    const read = vi.fn(async (hostId: string, request: StretchRead) => {
      if (hostId === POOL_HOST_ID) {
        return request.cursor === null ? promise : older.promise;
      }
      throw new HostRpcError({
        code: "E_HOST_UNSUPPORTED",
        message: "method not served",
        requestId: "page-on-old-relay",
        method: "host.communicationGraph.readPage",
        fatalDetails: null,
      });
    });
    const manager = new CommGraphCloudSubscriptionManager(
      "epic-1",
      { ...cloudPagePorts(recorded.opener), read },
      () => {},
      0,
    );
    const reconciled = relaysThrough([personComputer("relay-a")]);
    manager.reconcileRelays({
      ...reconciled,
      hostIds: ["relay-a", POOL_HOST_ID],
    });
    manager.attach();
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(recorded.requests).toEqual([]);
    const wire = cloudEvent({});
    const resumeCursor = { eventId: wire.eventId, ingestVersion: 10 };
    resolve({
      resumeCursor,
      page: {
        taskId: "epic-1",
        rows: [
          {
            ...normalizeCloudEvent(wire),
            ...resumeCursor,
            environmentId: null,
            peerEnd: null,
          },
        ],
        next: { eventId: wire.eventId, capturedAt: wire.capturedAt },
        readAt: 10,
        chats: [],
      },
    });
    await vi.waitFor(() => expect(recorded.requests).toHaveLength(1));
    expect(
      read.mock.calls
        .slice(0, 3)
        .map(([hostId, request]) => [hostId, request.cursor?.eventId ?? null]),
    ).toEqual([
      ["relay-a", null],
      [POOL_HOST_ID, null],
      [POOL_HOST_ID, wire.eventId],
    ]);
    expect(manager.getPublishedGraph().window).toBeNull();
    expect(recorded.requests).toHaveLength(1);
    const tail = recorded.requests[0];
    expect(tail.hostId).toBe(POOL_HOST_ID);
    expect(tail.readSinceCursor()).toEqual(resumeCursor);

    older.resolve({
      resumeCursor,
      page: { taskId: "epic-1", rows: [], next: null, readAt: 10, chats: [] },
    });
    await vi.waitFor(() =>
      expect(manager.getPublishedGraph().window?.stretch.rows).toHaveLength(1),
    );

    tail.handlers.onSnapshot([wire], 10, null);
    tail.handlers.onEvent(cloudEvent({ eventId: "next", ingestVersion: 11 }));
    expect(manager.getSnapshot().events.map((row) => row.eventId)).toEqual([
      wire.eventId,
      "next",
    ]);
    expect(tail.readSinceCursor()).toEqual({
      eventId: "next",
      ingestVersion: 11,
    });
    manager.dispose();
  });
});

describe("the held graph's card demand", () => {
  it("does not visit held rows when a late row is dropped or the live end advances at capacity", async () => {
    let visits = 0;
    const wireAt = (version: number, capturedAt: number) =>
      cloudEvent({
        eventId: `event-${version}`,
        originSequence: version,
        ingestVersion: version,
        capturedAt,
      });
    const rows = Array.from({ length: 2_000 }, (_, index) => {
      const wire = wireAt(index + 1, index + 10);
      return {
        ...normalizeCloudEvent(wire),
        eventId: wire.eventId,
        ingestVersion: wire.ingestVersion,
        environmentId: null,
        get peerEnd(): null {
          visits += 1;
          return null;
        },
        get senderAgentId() {
          visits += 1;
          return wire.senderAgentId;
        },
      };
    });
    const { opener, requests } = recordedOpener();
    const read = vi.fn(
      (_hostId: string, request: StretchRead): Promise<StretchPageAnswer> => {
        const end =
          request.cursor === null
            ? rows.length
            : request.cursor.capturedAt - 10;
        const start = Math.max(0, end - request.maxRows);
        return Promise.resolve({
          page: {
            taskId: "epic-1",
            rows: rows.slice(start, end),
            next:
              start === 0
                ? null
                : {
                    capturedAt: rows[start].timestamp,
                    eventId: rows[start].eventId,
                  },
            readAt: rows.length,
            chats: [],
          },
          resumeCursor: {
            ingestVersion: rows.length,
            eventId: "ffffffff-ffff-7fff-bfff-ffffffffffff",
          },
        });
      },
    );
    const manager = new CommGraphCloudSubscriptionManager(
      "epic-1",
      { ...cloudPagePorts(opener), read },
      () => undefined,
      0,
    );
    manager.reconcileRelays(relaysThrough([personComputer("relay-a")]));
    await attachCloudManager(manager);
    const tail = requests[0].handlers;
    tail.onSnapshot(
      Array.from({ length: 1_000 }, (_, index) =>
        wireAt(index + 2_001, index + 2_010),
      ),
      3_000,
      null,
    );
    const atCapacity = manager.getSnapshot().events;
    expect(atCapacity).toHaveLength(3_000);

    visits = 0;
    tail.onEvent(wireAt(3_001, 1));
    expect(manager.getSnapshot().events).toBe(atCapacity);
    expect(visits).toBe(0);

    visits = 0;
    tail.onEvent(wireAt(3_002, 4_000));
    expect(manager.getSnapshot().events).toHaveLength(3_000);
    expect(manager.getSnapshot().events.at(-1)?.eventId).toBe("event-3002");
    expect(visits).toBeLessThan(12);
    expect(read).toHaveBeenCalledTimes(4);
    manager.dispose();
  });

  it("reads a card for a held live row when that chat's record leaves", async () => {
    const { opener, requests } = recordedOpener();
    const known = new Set(["agent-a", "agent-b"]);
    const resume = { ingestVersion: 10, eventId: "event-1" };
    const read = vi.fn(
      (_hostId: string, request: StretchRead): Promise<StretchPageAnswer> =>
        Promise.resolve({
          page: {
            taskId: "epic-1",
            rows: [],
            next: null,
            readAt: 10,
            chats: [],
          },
          resumeCursor:
            request.purpose === "chats" ? resume : EMPTY_GRAPH_RESUME,
        }),
    );
    const manager = new CommGraphCloudSubscriptionManager(
      "epic-1",
      { ...cloudPagePorts(opener), read, isKnownChat: (id) => known.has(id) },
      () => undefined,
      0,
    );
    manager.reconcileRelays(relaysThrough([personComputer("relay-a")]));
    await attachCloudManager(manager);
    requests[0].handlers.onEvent(cloudEvent({}));
    expect(read).toHaveBeenCalledTimes(1);

    known.delete("agent-a");
    manager.refreshKnownChats((chatId) => chatId === "agent-a");

    expect(read.mock.calls[1]).toEqual([
      "relay-a",
      expect.objectContaining({
        purpose: "chats",
        cursor: { capturedAt: 1_000, eventId: "event-1" },
        maxRows: 1,
      }),
      expect.anything(),
    ]);
    manager.dispose();
  });
});

describe("watching the rows the feeds bring", () => {
  it("tells of rows sent before all that is held, and when some went by untold", async () => {
    const HEAD_ID = "ffffffff-ffff-7fff-bfff-ffffffffffff";
    const newest = cloudEvent({ eventId: "newest", capturedAt: 50_000 });
    const headPage = (ingestVersion: number): StretchPageAnswer => ({
      page: {
        taskId: "epic-1",
        rows: [
          {
            ...normalizeCloudEvent(newest),
            eventId: newest.eventId,
            ingestVersion: newest.ingestVersion,
            environmentId: null,
            peerEnd: null,
          },
        ],
        next: { capturedAt: newest.capturedAt, eventId: newest.eventId },
        readAt: ingestVersion,
        chats: [],
      },
      resumeCursor: { ingestVersion, eventId: HEAD_ID },
    });
    const { opener, requests } = recordedOpener();
    const answers: Array<(answer: StretchPageAnswer) => void> = [];
    const manager = new CommGraphCloudSubscriptionManager(
      "epic-1",
      {
        ...cloudPagePorts(opener),
        read: () => new Promise((resolve) => answers.push(resolve)),
      },
      () => undefined,
      0,
    );
    manager.reconcileRelays(relaysThrough([personComputer("relay-a")]));
    manager.attach();
    const told: Array<number | null> = [];
    manager.watchRows((rows) => told.push(rows === null ? null : rows.length));
    answers[0](headPage(10));
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    expect(manager.appliedThrough).toEqual({
      ingestVersion: 10,
      eventId: HEAD_ID,
    });

    // More than can wait for the older page that is on its way.
    const early = Array.from({ length: 3_001 }, (_, index) =>
      cloudEvent({ eventId: `early-${index}`, ingestVersion: 11 + index }),
    );
    requests[0].handlers.onSnapshot(early, 3_011, null);
    expect(told).toEqual([3_001]);
    requests[0].handlers.onEvent(early[3_000]);
    expect(told).toEqual([3_001]);

    answers[2](headPage(3_020));
    await vi.waitFor(() => expect(requests).toHaveLength(2));

    expect(told).toEqual([3_001, null]);
    manager.dispose();
  });

  it("tells what the drawn arms bring and how far they are applied, of a new arm once it is drawn", () => {
    const manager = synchronousManager(
      "epic-1",
      recordedOpener().opener,
      () => undefined,
    );
    const claim = {};
    const armOf = (
      key: string,
      lifetime: object | null,
      eventIds: ReadonlyArray<string>,
    ): EnvironmentArmGraphHistory => ({
      key,
      environmentId: `environment-of-${key}`,
      lifetime,
      cursor: { ingestVersion: 1, eventId: eventIds.at(-1) ?? "none" },
      events: eventIds.map((eventId) => cloudEvent({ eventId })),
    });
    const bring = (
      historySettled: boolean,
      ...histories: ReadonlyArray<EnvironmentArmGraphHistory>
    ): void =>
      manager.setCompositionSources(claim, {
        arm: {
          histories,
          events: histories.flatMap(({ events }) => events),
          historySettled,
          pending: false,
          failed: false,
          arrivals: [],
        },
        unavailable: true,
        authorized: true,
      });
    const told: Array<string | undefined> = [];
    const stop = manager.watchRows((rows) =>
      told.push(...(rows ?? []).map(({ eventId }) => eventId)),
    );
    const applied = () =>
      manager.drawnArms.map(({ environmentId, appliedThrough }) => [
        environmentId,
        appliedThrough?.eventId,
      ]);
    const [one, two] = [{}, {}];

    bring(true, armOf("team-1", one, ["a"]));
    expect(told).toEqual([]);
    bring(false, armOf("team-1", one, ["a", "b"]), armOf("team-2", null, []));
    expect(told).toEqual(["b"]);

    // Its history is still coming, and the picture is without it.
    const first = armOf("team-1", one, ["a", "b"]);
    bring(false, first, armOf("team-2", two, ["c"]));
    expect(told).toEqual(["b"]);
    expect(applied()).toEqual([["environment-of-team-1", "b"]]);

    bring(true, first, armOf("team-2", two, ["c", "d"]));
    expect(told).toEqual(["b"]);
    expect(applied()).toEqual([
      ["environment-of-team-1", "b"],
      ["environment-of-team-2", "d"],
    ]);

    // A frame can go on without a message that this person may read.
    const past = { ingestVersion: 2, eventId: "z" };
    bring(true, { ...first, cursor: past }, armOf("team-2", two, ["c", "d"]));
    expect(told).toEqual(["b"]);
    expect(manager.drawnArms[0].appliedThrough).toBe(past);

    bring(true, first, armOf("team-2", two, ["c", "d", "e"]));
    expect(told).toEqual(["b", "e"]);
    bring(true, first, armOf("team-2", {}, ["c", "d", "e", "f"]));
    stop();
    bring(true, armOf("team-1", one, ["a", "b", "g"]));

    expect(told).toEqual(["b", "e"]);
    manager.dispose();
  });
});

describe("CommGraphCloudSubscriptionManager", () => {
  it("normalizes cloud identity and uses one cursor-aware path for snapshots and events", async () => {
    const recorded = recordedOpener();
    const manager = synchronousManager(
      "epic-1",
      recorded.opener,
      () => undefined,
    );
    manager.setRelayHostIds(["relay-b"]);
    await attachCloudManager(manager);
    const handlers = recorded.requests[0].handlers;

    handlers.onAvailability("available");
    handlers.onSnapshot([cloudEvent({})], 10, null);
    expect(manager.getSnapshot().initialHistoryCaughtUp).toBe(false);
    expect(manager.getSnapshot().initialHistoryCaughtUp).toBe(false);
    handlers.onCaughtUp({ ingestVersion: 10, eventId: "event-1" }, 10);
    expect(manager.getSnapshot().initialHistoryCaughtUp).toBe(true);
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
    await attachCloudManager(manager);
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

  it("carries a cross-task row's peerEpicId through onto the normalized event", async () => {
    const recorded = recordedOpener();
    const manager = synchronousManager(
      "epic-1",
      recorded.opener,
      () => undefined,
    );
    manager.setRelayHostIds(["relay-b"]);
    await attachCloudManager(manager);
    const handlers = recorded.requests[0].handlers;

    handlers.onAvailability("available");
    handlers.onSnapshot([cloudEvent({ peerEpicId: "epic-peer-1" })], 10, null);

    expect(manager.getSnapshot().events[0]?.peerEpicId).toBe("epic-peer-1");
  });

  it("advances resume progress through a caught-up skipped terminal row", async () => {
    const recorded = recordedOpener();
    const manager = synchronousManager(
      "epic-1",
      recorded.opener,
      () => undefined,
    );
    manager.setRelayHostIds(["relay-b"]);
    await attachCloudManager(manager);
    const handlers = recorded.requests[0].handlers;

    handlers.onAvailability("available");
    handlers.onSnapshot([cloudEvent({})], 11, null);
    handlers.onCaughtUp(
      { ingestVersion: 11, eventId: "unrepresentable-row" },
      11,
    );

    expect(manager.getSnapshot().initialHistoryCaughtUp).toBe(true);
    expect(recorded.requests[0].readSinceCursor()).toEqual({
      ingestVersion: 11,
      eventId: "unrepresentable-row",
    });
  });

  it("suppresses initial and historical-upload pulses but reports a later live row", async () => {
    const recorded = recordedOpener();
    const manager = synchronousManager(
      "epic-1",
      recorded.opener,
      () => undefined,
    );
    manager.setRelayHostIds(["relay-b"]);
    await attachCloudManager(manager);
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

  it("keeps cloud rows through a transient relay failure - never clears events on a reconnecting status", async () => {
    const recorded = recordedOpener();
    const manager = synchronousManager(
      "epic-1",
      recorded.opener,
      () => undefined,
    );
    manager.setRelayHostIds(["relay-a"]);
    await attachCloudManager(manager);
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
    expect(manager.getSnapshot().events.map((event) => event.eventId)).toEqual([
      "cloud-only",
    ]);
  });

  it("fails over when the preferred relay throws synchronously while dialing", async () => {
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
    await attachCloudManager(manager);

    expect(requests).toHaveLength(1);
    expect(requests[0].hostId).toBe("relay-healthy");
    expect(manager.getSnapshot().hosts[0]?.hostId).toBe("relay-healthy");
  });

  it("keeps the replacement handle when a relay fails synchronously during opening", async () => {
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
    await attachCloudManager(manager);

    expect(requests.map((request) => request.hostId)).toEqual([
      "relay-stale",
      "relay-healthy",
    ]);
    expect(staleClosed).toBe(true);
    expect(replacementClosed).toBe(false);

    manager.detach();
    expect(replacementClosed).toBe(true);
  });

  it("retries a rejected relay when its directory readiness changes in place", async () => {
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

    manager.reconcileRelays({
      hostIds: ["relay-a"],
      readinessKeys: new Map([["relay-a", "missing-endpoint"]]),
      feeds: KNOWN_RELAYS.feeds,
    });
    await attachCloudManager(manager);
    expect(requests).toHaveLength(0);

    shouldFail = false;
    manager.reconcileRelays({
      hostIds: ["relay-a"],
      readinessKeys: new Map([["relay-a", "available:v2"]]),
      feeds: KNOWN_RELAYS.feeds,
    });

    expect(requests).toHaveLength(1);
    expect(requests[0].hostId).toBe("relay-a");
  });

  it("reopens an active relay when its directory readiness rotates", async () => {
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

    manager.reconcileRelays({
      hostIds: ["relay-a"],
      readinessKeys: new Map([["relay-a", "available:v1"]]),
      feeds: KNOWN_RELAYS.feeds,
    });
    await attachCloudManager(manager);
    expect(requests).toHaveLength(1);

    manager.reconcileRelays({
      hostIds: ["relay-a"],
      readinessKeys: new Map([["relay-a", "available:v2"]]),
      feeds: KNOWN_RELAYS.feeds,
    });

    expect(firstClosed).toBe(true);
    expect(requests).toHaveLength(2);
    expect(requests[1].hostId).toBe("relay-a");
  });

  it("keeps an active relay open when another host's readiness changes", async () => {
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

    manager.reconcileRelays({
      hostIds: ["relay-a", "relay-b"],
      readinessKeys: new Map([
        ["relay-a", "available:v1"],
        ["relay-b", "available:v1"],
      ]),
      feeds: KNOWN_RELAYS.feeds,
    });
    await attachCloudManager(manager);

    manager.reconcileRelays({
      hostIds: ["relay-a", "relay-b"],
      readinessKeys: new Map([
        ["relay-a", "available:v1"],
        ["relay-b", "available:v2"],
      ]),
      feeds: KNOWN_RELAYS.feeds,
    });

    expect(close).not.toHaveBeenCalled();
    expect(requests).toHaveLength(1);
    expect(requests[0].hostId).toBe("relay-a");
  });

  it("retries retained relays after a detached surface reattaches", async () => {
    const recorded = recordedOpener();
    const manager = synchronousManager(
      "epic-1",
      recorded.opener,
      () => undefined,
    );
    manager.setRelayHostIds(["relay-a"]);
    await attachCloudManager(manager);
    recorded.requests[0].handlers.onStatus("unsupported");
    expect(manager.getPublishedGraph().unsupported).toBe(true);

    manager.detach();
    await attachCloudManager(manager);

    expect(recorded.requests).toHaveLength(2);
    expect(recorded.requests[1].hostId).toBe("relay-a");
  });

  it("revokes established cloud authority when every relay is incompatible", async () => {
    const recorded = recordedOpener();
    const manager = synchronousManager(
      "epic-1",
      recorded.opener,
      () => undefined,
    );
    manager.setRelayHostIds(["relay-a"]);
    await attachCloudManager(manager);
    recorded.requests[0].handlers.onAvailability("available");

    recorded.requests[0].handlers.onStatus("unsupported");

    expect(manager.getPublishedGraph().unsupported).toBe(true);
  });

  it("publishes a retryable failure when the current relay replaces an unsupported one", async () => {
    const { opener, requests } = recordedOpener();
    const manager = synchronousManager("epic-1", opener, () => undefined);
    manager.setRelayHostIds(["relay-a"]);
    await attachCloudManager(manager);
    requests[0].handlers.onStatus("unsupported");
    expect(manager.getPublishedGraph()).toMatchObject({
      exhausted: true,
      unsupported: true,
    });

    manager.setRelayHostIds(["relay-b"]);
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    requests[1].handlers.onStatus("unreachable");

    expect(manager.getPublishedGraph()).toMatchObject({
      exhausted: true,
      unsupported: false,
    });
  });

  it.each(["unreachable", "denied"] as const)(
    "fails over a %s relay without losing established cloud authority",
    async (status) => {
      const recorded = recordedOpener();
      const manager = synchronousManager(
        "epic-1",
        recorded.opener,
        () => undefined,
      );
      manager.setRelayHostIds(["relay-a", "relay-b"]);
      await attachCloudManager(manager);
      recorded.requests[0].handlers.onAvailability("available");
      recorded.requests[0].handlers.onStatus(status);

      expect(recorded.requests).toHaveLength(2);
      expect(recorded.requests[1].hostId).toBe("relay-b");
    },
  );

  it("fails over when a relay remains reconnecting past the bounded deadline", async () => {
    vi.useFakeTimers();
    const recorded = recordedOpener();
    const manager = synchronousManager(
      "epic-1",
      recorded.opener,
      () => undefined,
    );
    try {
      manager.setRelayHostIds(["relay-a", "relay-b"]);
      await attachCloudManager(manager);
      recorded.requests[0].handlers.onAvailability("available");
      recorded.requests[0].handlers.onStatus("reconnecting");

      vi.advanceTimersByTime(14_999);
      expect(recorded.requests).toHaveLength(1);

      vi.advanceTimersByTime(1);
      expect(recorded.requests).toHaveLength(2);
      expect(recorded.requests[1].hostId).toBe("relay-b");
    } finally {
      manager.dispose();
      vi.useRealTimers();
    }
  });

  it("starts a new bounded relay cycle after every retryable candidate times out", async () => {
    vi.useFakeTimers();
    const recorded = recordedOpener();
    const manager = synchronousManager(
      "epic-1",
      recorded.opener,
      () => undefined,
    );
    try {
      manager.setRelayHostIds(["relay-a", "relay-b"]);
      await attachCloudManager(manager);
      recorded.requests[0].handlers.onAvailability("available");
      recorded.requests[0].handlers.onStatus("reconnecting");

      vi.advanceTimersByTime(15_000);
      expect(recorded.requests[1].hostId).toBe("relay-b");
      recorded.requests[1].handlers.onStatus("reconnecting");

      vi.advanceTimersByTime(15_000);
      expect(recorded.requests).toHaveLength(3);
      expect(recorded.requests[2].hostId).toBe("relay-a");
    } finally {
      manager.dispose();
      vi.useRealTimers();
    }
  });

  it("projects a cloud feed status to every origin host", async () => {
    const recorded = recordedOpener();
    const manager = synchronousManager(
      "epic-1",
      recorded.opener,
      () => undefined,
    );
    manager.setOriginHostIds(["origin-a", "origin-b"]);
    manager.setRelayHostIds(["relay-a"]);
    await attachCloudManager(manager);
    recorded.requests[0].handlers.onStatus("reconnecting");

    expect(manager.getSnapshot().hosts).toEqual([
      expect.objectContaining({ hostId: "origin-a", status: "reconnecting" }),
      expect.objectContaining({ hostId: "origin-b", status: "reconnecting" }),
    ]);
  });

  it("publishes a denied last relay as unreachable", async () => {
    const recorded = recordedOpener();
    const manager = synchronousManager(
      "epic-1",
      recorded.opener,
      () => undefined,
    );
    manager.setOriginHostIds(["origin-a"]);
    manager.setRelayHostIds(["relay-a"]);
    await attachCloudManager(manager);
    recorded.requests[0].handlers.onStatus("denied");

    expect(manager.getSnapshot().hosts).toEqual([
      expect.objectContaining({ hostId: "origin-a", status: "unreachable" }),
    ]);
    expect(recorded.requests).toHaveLength(1);
  });

  it("keeps duplicate cloud origin sequences independently addressable in playback", async () => {
    const recorded = recordedOpener();
    const manager = synchronousManager(
      "epic-1",
      recorded.opener,
      () => undefined,
    );
    manager.setRelayHostIds(["relay-a"]);
    await attachCloudManager(manager);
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

  it("applies an advancing frontier without reconnecting, and forgets the pruned open rows", async () => {
    const recorded = recordedOpener();
    const manager = synchronousManager("epic-1", recorded.opener, (rowKeys) =>
      dropCommGraphRowOpenKeys("epic-1", rowKeys),
    );
    manager.setRelayHostIds(["relay-b"]);
    await attachCloudManager(manager);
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
    expect(manager.getSnapshot().lastArrival?.eventId).toBe("live-8");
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

    it("keeps a live incumbent through a pure order change: no close, no open, no timer change", async () => {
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
          feeds: KNOWN_RELAYS.feeds,
        });
        await attachCloudManager(manager);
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
          feeds: KNOWN_RELAYS.feeds,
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

    it("clears only the changed host's verdict on another host's readiness change, keeping the incumbent", async () => {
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
        feeds: KNOWN_RELAYS.feeds,
      });
      await attachCloudManager(manager);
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
        feeds: KNOWN_RELAYS.feeds,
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

    it("reopens onto the new first candidate when the incumbent's own key changes", async () => {
      const tracked = trackedOpener();
      const manager = synchronousManager(
        "epic-1",
        tracked.opener,
        () => undefined,
      );
      manager.reconcileRelays({
        hostIds: ["relay-incumbent"],
        readinessKeys: new Map([["relay-incumbent", "available:v1"]]),
        feeds: KNOWN_RELAYS.feeds,
      });
      await attachCloudManager(manager);
      expect(tracked.opens.map((request) => request.hostId)).toEqual([
        "relay-incumbent",
      ]);

      manager.reconcileRelays({
        hostIds: ["relay-ahead", "relay-incumbent"],
        readinessKeys: new Map([
          ["relay-ahead", "available:v1"],
          ["relay-incumbent", "available:v2"],
        ]),
        feeds: KNOWN_RELAYS.feeds,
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

    it("opens exactly one relay - the new first candidate - when the active host is removed and replaced together", async () => {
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
        feeds: KNOWN_RELAYS.feeds,
      });
      await attachCloudManager(manager);
      expect(tracked.opens.map((request) => request.hostId)).toEqual([
        "relay-a",
      ]);

      manager.reconcileRelays({
        hostIds: ["relay-c"],
        readinessKeys: new Map([["relay-c", "available:v1"]]),
        feeds: KNOWN_RELAYS.feeds,
      });

      // Applied before the list, the readiness keys alone would redial relay-a,
      // whose own key is gone, only for the list to close it again.
      expect(tracked.closeSpyFor("relay-a")).toHaveBeenCalledTimes(1);
      expect(tracked.opens.map((request) => request.hostId)).toEqual([
        "relay-a",
        "relay-c",
      ]);
    });

    it("keeps a synchronous unsupported verdict through the same reconcile and opens the next candidate once", async () => {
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
        feeds: KNOWN_RELAYS.feeds,
      });
      await attachCloudManager(manager);
      expect(opens.map((request) => request.hostId)).toEqual(["relay-a"]);

      manager.reconcileRelays({
        hostIds: ["relay-new", "relay-fallback"],
        readinessKeys: new Map([
          ["relay-new", "available:v1"],
          ["relay-fallback", "available:v1"],
        ]),
        feeds: KNOWN_RELAYS.feeds,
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

    it("arms exactly one failover timer for a reconnecting incumbent once an alternative appears, unmoved by a later reorder or unrelated readiness change", async () => {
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
          feeds: KNOWN_RELAYS.feeds,
        });
        await attachCloudManager(manager);
        tracked.opens[0].handlers.onStatus("reconnecting");
        // No alternative listed yet: no deadline armed.
        expect(vi.getTimerCount()).toBe(0);

        manager.reconcileRelays({
          hostIds: ["relay-a", "relay-b"],
          readinessKeys: new Map([
            ["relay-a", "available:v1"],
            ["relay-b", "available:v1"],
          ]),
          feeds: KNOWN_RELAYS.feeds,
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
          feeds: KNOWN_RELAYS.feeds,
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
          feeds: KNOWN_RELAYS.feeds,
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

    it("clears an unsupported alternative's verdict and arms the failover timer on its readiness change", async () => {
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
          feeds: KNOWN_RELAYS.feeds,
        });
        await attachCloudManager(manager);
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
          feeds: KNOWN_RELAYS.feeds,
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

  describe("a computer it was read through that turns out to be a team's", () => {
    const A = personComputer("relay-a");
    const B = personComputer("relay-b");
    const A_OF_A_TEAM = teamComputer("relay-a", "launch");
    const HEAD = { ingestVersion: 900, eventId: "event-900" };

    /** `listed`, with those of `asked` and the pool behind them to ask. */
    function withPool(
      listed: ReadonlyArray<HostDirectoryEntry>,
      asked: ReadonlyArray<HostDirectoryEntry>,
    ): CommGraphRelayReconciliation {
      return {
        ...relaysThrough(listed),
        hostIds: [...asked.map((entry) => entry.hostId), POOL_HOST_ID],
      };
    }

    async function openThrough(
      first: CommGraphRelayReconciliation,
      noPageFrom: string | null,
    ) {
      const { opener, requests } = recordedOpener();
      const ports = cloudPagePorts(opener);
      const manager = new CommGraphCloudSubscriptionManager(
        "epic-1",
        {
          ...ports,
          read: (hostId, request, signal) =>
            hostId === noPageFrom
              ? Promise.reject(new Error("page unreachable"))
              : ports.read(hostId, request, signal),
        },
        () => {},
        0,
      );
      manager.reconcileRelays(first);
      await attachCloudManager(manager);
      return {
        manager,
        requests,
        /** The newest stream brings the history up to version 900. */
        bringHistory: () => {
          const { handlers } = requests[requests.length - 1];
          handlers.onAvailability("available");
          handlers.onSnapshot([cloudEvent(HEAD)], 900, null);
          handlers.onCaughtUp(HEAD, 900);
        },
      };
    }

    it("reads a new head page through a successor after a scope change", async () => {
      const feed = await openThrough(withPool([A, B], [A, B]), null);
      feed.bringHistory();

      feed.manager.reconcileRelays(withPool([A_OF_A_TEAM, B], [B]));
      await vi.waitFor(() => expect(feed.requests).toHaveLength(2));

      expect(feed.requests.map((request) => request.hostId)).toEqual([
        "relay-a",
        "relay-b",
      ]);
      expect(feed.requests[1].readSinceCursor()).toEqual(EMPTY_GRAPH_RESUME);
      expect(feed.manager.getSnapshot()).toMatchObject({
        events: [],
        initialHistoryCaughtUp: false,
      });
      feed.requests[1].handlers.onSnapshot(
        [cloudEvent({ eventId: "event-20", ingestVersion: 20 })],
        20,
        null,
      );
      // The computer stays the team's, and another one is new to the list.
      feed.manager.reconcileRelays(
        withPool([A_OF_A_TEAM, B, personComputer("relay-c")], [B]),
      );
      expect(feed.requests).toHaveLength(2);
      expect(
        feed.manager.getSnapshot().events.map((event) => event.eventId),
      ).toEqual(["event-20"]);
    });

    it("starts from a new page when a relay changes feeds without a pool", async () => {
      const feed = await openThrough(relaysThrough([A]), null);
      feed.bringHistory();
      const beforePrune = feed.manager.getPublishedGraph().readScope;
      feed.requests[0].handlers.onSnapshot([], 900, 500);
      const previousScope = feed.manager.getPublishedGraph().readScope;
      expect(previousScope).not.toBe(beforePrune);

      feed.manager.reconcileRelays(relaysThrough([A_OF_A_TEAM]));
      await vi.waitFor(() => expect(feed.requests).toHaveLength(2));

      expect(feed.requests[1].readSinceCursor()).toEqual(EMPTY_GRAPH_RESUME);
      expect(feed.manager.getPublishedGraph().readScope).not.toBe(
        previousScope,
      );
      expect(feed.manager.getSnapshot().events).toEqual([]);
      feed.requests[1].handlers.onEvent(
        cloudEvent({ eventId: "team-20", ingestVersion: 20 }),
      );
      expect(
        feed.manager.getSnapshot().events.map((event) => event.eventId),
      ).toEqual(["team-20"]);
    });

    it("resets the window even after the changed host has given way", async () => {
      const feed = await openThrough(withPool([A, B], [A, B]), null);
      feed.bringHistory();
      feed.manager.reconcileRelays(withPool([A, B], [B]));
      expect(feed.requests[1].readSinceCursor()).toEqual(HEAD);

      feed.manager.reconcileRelays(withPool([A_OF_A_TEAM, B], [B]));
      await vi.waitFor(() => expect(feed.requests).toHaveLength(3));

      expect(feed.requests.map((request) => request.hostId)).toEqual([
        "relay-a",
        "relay-b",
        "relay-b",
      ]);
      expect(feed.requests[2].readSinceCursor()).toEqual(EMPTY_GRAPH_RESUME);
      expect(feed.manager.getSnapshot().events).toEqual([]);
    });

    it("starts a new page after the detached scope changes", async () => {
      const feed = await openThrough(withPool([A, B], [A, B]), null);
      feed.bringHistory();
      feed.manager.detach();

      feed.manager.reconcileRelays(withPool([A_OF_A_TEAM, B], [B]));

      expect(feed.manager.getSnapshot().events).toEqual([]);
      expect(feed.requests).toHaveLength(1);
      await attachCloudManager(feed.manager);
      expect(feed.requests).toHaveLength(2);
      expect(feed.requests[1].readSinceCursor()).toEqual(EMPTY_GRAPH_RESUME);
    });

    it.each([
      { change: "is offline", next: withPool([A, B], [B]) },
      { change: "is missing from the list", next: withPool([B], [B]) },
    ])(
      "goes on from what it holds while the computer $change",
      async ({ next }) => {
        const feed = await openThrough(withPool([A, B], [A, B]), null);
        feed.bringHistory();

        feed.manager.reconcileRelays(next);

        expect(feed.requests[1].hostId).toBe("relay-b");
        expect(feed.requests[1].readSinceCursor()).toEqual(HEAD);
        expect(feed.manager.getSnapshot().events).toHaveLength(1);
      },
    );

    it("goes on as it was when the computer had brought nothing", async () => {
      const feed = await openThrough(withPool([A, B], [A, B]), "relay-a");
      feed.bringHistory();
      const window = feed.manager.getPublishedGraph().window;

      feed.manager.reconcileRelays(withPool([A_OF_A_TEAM, B], [B]));

      expect(feed.requests.map(({ hostId }) => hostId)).toEqual(["relay-b"]);
      expect(feed.manager.getSnapshot().events).toHaveLength(1);
      expect(feed.manager.getPublishedGraph().window).toBe(window);
    });

    it("treats a newly applied frontier as supply even if no held row was deleted", async () => {
      const feed = await openThrough(withPool([A, B], [B]), null);
      feed.bringHistory();

      feed.manager.reconcileRelays(withPool([A, B], [A]));
      expect(feed.requests[1].readSinceCursor()).toEqual(HEAD);
      const { readScope } = feed.manager.getPublishedGraph();
      feed.requests[1].handlers.onSnapshot([], 900, 1);
      expect(feed.manager.getSnapshot().events).toHaveLength(1);
      // A panel can hold a message that was deleted.
      expect(feed.manager.getPublishedGraph().readScope).not.toBe(readScope);

      feed.manager.reconcileRelays(withPool([A_OF_A_TEAM, B], [B]));
      await vi.waitFor(() => expect(feed.requests).toHaveLength(3));

      expect(feed.requests[2].readSinceCursor()).toEqual(EMPTY_GRAPH_RESUME);
      expect(feed.manager.getSnapshot().events).toEqual([]);
    });

    it("resumes at an exact row within a version after a relay gives way to the pool", async () => {
      const feed = await openThrough(withPool([A], [A]), null);
      const first = { ingestVersion: 70, eventId: "event-a" };
      const second = { ingestVersion: 70, eventId: "event-b" };
      feed.requests[0].handlers.onSnapshot([cloudEvent(first)], 70, null);
      feed.manager.reconcileRelays(withPool([A], []));

      expect(feed.requests[1].hostId).toBe(POOL_HOST_ID);
      expect(feed.requests[1].readSinceCursor()).toEqual(first);
      feed.requests[0].handlers.onEvent(cloudEvent(second));
      expect(
        feed.manager.getSnapshot().events.map((row) => row.eventId),
      ).toEqual([first.eventId]);
      feed.requests[1].handlers.onSnapshot([cloudEvent(second)], 70, null);
      feed.requests[1].handlers.onCaughtUp(second, 70);
      expect(feed.requests[1].readSinceCursor()).toEqual(second);
      expect(
        feed.manager.getSnapshot().events.map((row) => row.eventId),
      ).toEqual([first.eventId, second.eventId]);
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
    async function setUp(): Promise<{
      readonly manager: CommGraphCloudSubscriptionManager;
      readonly handlers: CommGraphCloudSubscriptionHandlers;
      readonly listener: Mock;
    }> {
      const recorded = recordedOpener();
      const manager = new CommGraphCloudSubscriptionManager(
        "epic-1",
        cloudPagePorts(recorded.opener),
        () => undefined,
        WINDOW_MS,
      );
      manager.reconcileRelays(KNOWN_RELAYS);
      manager.setRelayHostIds(["relay-b"]);
      await attachCloudManager(manager);
      const listener = vi.fn();
      manager.subscribe(listener);
      const handlers = recorded.requests[0].handlers;
      handlers.onAvailability("available");
      vi.advanceTimersByTime(1_000);
      listener.mockClear();
      return { manager, handlers, listener };
    }

    it("N frames in one window notify exactly twice", async () => {
      const { manager, handlers, listener } = await setUp();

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

    it("a frame after a quiet period notifies immediately", async () => {
      const { manager, handlers, listener } = await setUp();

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

    it("a status change mid-window commits immediately with the rows so far and cancels the trailing timer", async () => {
      const { manager, handlers, listener } = await setUp();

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

    it("an unchanged status does not notify", async () => {
      const { handlers, listener } = await setUp();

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

    it("publishes the opening page before the relay repeats its connecting status", async () => {
      const recorded = recordedOpener();
      const manager = new CommGraphCloudSubscriptionManager(
        "epic-1",
        cloudPagePorts(recorded.opener),
        () => undefined,
        WINDOW_MS,
      );
      manager.reconcileRelays(KNOWN_RELAYS);
      manager.setRelayHostIds(["relay-b"]);
      await attachCloudManager(manager);
      const listener = vi.fn();
      manager.subscribe(listener);

      expect(manager.getSnapshot().hosts).toEqual([
        expect.objectContaining({ hostId: "relay-b", status: "connecting" }),
      ]);
      recorded.requests[0].handlers.onStatus("connecting");
      expect(listener).not.toHaveBeenCalled();
    });

    it("live rows landing inside one window pulse once - accepted on purpose", async () => {
      const { manager, handlers, listener } = await setUp();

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

    it("dispose with a trailing commit pending notifies nobody and does not throw", async () => {
      const { manager, handlers, listener } = await setUp();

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

    it("a zero window publishes every frame", async () => {
      const recorded = recordedOpener();
      const manager = new CommGraphCloudSubscriptionManager(
        "epic-1",
        cloudPagePorts(recorded.opener),
        () => undefined,
        0,
      );
      manager.reconcileRelays(KNOWN_RELAYS);
      manager.setRelayHostIds(["relay-b"]);
      await attachCloudManager(manager);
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

    it("a frame that prunes rows publishes at once, inside an open window", async () => {
      // `setUp()` wires the manager with `() => undefined` as `onRowsPruned`,
      // so this case builds the manager the same way `setUp()` does but with
      // a recording callback instead - the smaller diff, since no other case
      // in this block needs the pruned keys back.
      const recorded = recordedOpener();
      const prunedRowKeyBatches: ReadonlySet<string>[] = [];
      const manager = new CommGraphCloudSubscriptionManager(
        "epic-1",
        cloudPagePorts(recorded.opener),
        (rowKeys) => {
          prunedRowKeyBatches.push(rowKeys);
        },
        WINDOW_MS,
      );
      manager.reconcileRelays(KNOWN_RELAYS);
      manager.setRelayHostIds(["relay-b"]);
      await attachCloudManager(manager);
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
