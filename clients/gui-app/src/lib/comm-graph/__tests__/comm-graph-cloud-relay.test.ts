import { afterEach, describe, expect, it, vi } from "vitest";
import { armEvent } from "@/hooks/environment/__tests__/arm-pool-test-support";
import {
  CommGraphCloudRelay,
  type CommGraphRelayTurn,
} from "@/lib/comm-graph/comm-graph-cloud-relay";
import {
  CommGraphCloudSubscriptionManager,
  type CommGraphCloudSubscriptionRequest,
} from "@/lib/comm-graph/comm-graph-cloud-subscription";
import { commGraphFeedsOf } from "@/lib/comm-graph/comm-graph-feed";
import {
  personComputer,
  relaysThrough,
  teamComputer,
} from "./listed-computers";

/** The person's computers that these cases ask, none of them listed to be yet. */
const KNOWN_RELAYS = {
  ...relaysThrough(["relay-a", "relay-b", "relay-c"].map(personComputer)),
  hostIds: [],
};

interface RecordedRelay {
  readonly relay: CommGraphCloudRelay;
  readonly turns: CommGraphRelayTurn[];
  readonly closedHostIds: string[];
  /** What `isExhausted()` answered each time a stream was closed. */
  readonly exhaustedAtClose: boolean[];
  /** What `isExhausted()` answered each time the change callback was told. */
  readonly exhaustedAtChange: boolean[];
}

function recordedRelay(): RecordedRelay {
  const turns: CommGraphRelayTurn[] = [];
  const closedHostIds: string[] = [];
  const exhaustedAtClose: boolean[] = [];
  const exhaustedAtChange: boolean[] = [];
  const relay: CommGraphCloudRelay = new CommGraphCloudRelay(
    "epic-1",
    (turn) => {
      turns.push(turn);
      return {
        close: () => {
          closedHostIds.push(turn.hostId);
          exhaustedAtClose.push(relay.isExhausted());
        },
      };
    },
    () => {
      exhaustedAtChange.push(relay.isExhausted());
    },
  );
  relay.reconcileRelays(KNOWN_RELAYS);
  return {
    relay,
    turns,
    closedHostIds,
    exhaustedAtClose,
    exhaustedAtChange,
  };
}

/** Installs the hosts to ask, with nothing to dial them by. */
function listHosts(
  relay: CommGraphCloudRelay,
  hostIds: ReadonlyArray<string>,
): void {
  relay.reconcileRelays({
    hostIds,
    readinessKeys: new Map(),
    feeds: KNOWN_RELAYS.feeds,
  });
}

describe("CommGraphCloudRelay", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(["unsupported", "unreachable"] as const)(
    "does not hear %s from a turn that is over",
    (status) => {
      const { relay, turns, closedHostIds } = recordedRelay();
      listHosts(relay, ["relay-a", "relay-b"]);
      relay.attach();
      turns[0].report("unreachable");

      turns[0].report(status);

      expect(turns.map((turn) => turn.hostId)).toEqual(["relay-a", "relay-b"]);
      expect(turns[0].isCurrent()).toBe(false);
      expect(turns[1].isCurrent()).toBe(true);
      expect(relay.getRelayHostId()).toBe("relay-b");
      expect(closedHostIds).toEqual(["relay-a"]);
    },
  );

  it("is not exhausted before it is attached", () => {
    const { relay } = recordedRelay();
    listHosts(relay, ["relay-a", "relay-b"]);

    expect(relay.isExhausted()).toBe(false);
  });

  it("is not exhausted with no hosts to ask", () => {
    const { relay } = recordedRelay();
    listHosts(relay, []);
    relay.attach();

    expect(relay.isExhausted()).toBe(false);
  });

  it("is exhausted only once every host has ended its turn, until it is detached", () => {
    const { relay, turns, exhaustedAtChange } = recordedRelay();
    listHosts(relay, ["relay-a", "relay-b"]);
    relay.attach();
    expect(relay.isExhausted()).toBe(false);

    turns[0].report("unreachable");
    expect(relay.isExhausted()).toBe(false);

    turns[1].report("unreachable");
    expect(relay.isExhausted()).toBe(true);
    expect(exhaustedAtChange.at(-1)).toBe(true);

    relay.detach();
    expect(relay.isExhausted()).toBe(false);
  });

  it("is not unsupported when one host was only unreachable, attached or not", () => {
    const { relay, turns } = recordedRelay();
    listHosts(relay, ["relay-a", "relay-b"]);
    relay.attach();
    turns[0].report("unsupported");
    turns[1].report("unreachable");
    expect(relay.isExhausted()).toBe(true);
    expect(relay.isUnsupported()).toBe(false);

    relay.detach();
    expect(relay.isUnsupported()).toBe(false);

    listHosts(relay, ["relay-a"]);
    expect(relay.isUnsupported()).toBe(false);
  });

  it("asks the hosts given as successors only once the host in use ends its turn", () => {
    const { relay, turns, closedHostIds } = recordedRelay();
    relay.reconcileRelays({
      hostIds: ["relay-a", "relay-b"],
      readinessKeys: new Map([
        ["relay-a", "dialed"],
        ["relay-b", "dialed"],
      ]),
      feeds: KNOWN_RELAYS.feeds,
    });
    relay.attach();

    relay.reconcileSuccessors({
      hostIds: ["relay-c", "relay-a"],
      readinessKeys: new Map([
        ["relay-c", "unknown"],
        ["relay-a", "unknown"],
      ]),
      feeds: KNOWN_RELAYS.feeds,
    });
    expect(closedHostIds).toEqual([]);
    turns[0].report("unreachable");

    expect(turns.map((turn) => turn.hostId)).toEqual(["relay-a", "relay-c"]);
  });

  it("passes over a host whose feed is not known and asks the next one", () => {
    const { relay, turns } = recordedRelay();
    listHosts(relay, ["unlisted", "relay-a"]);

    relay.attach();

    expect(turns.map((turn) => turn.hostId)).toEqual(["relay-a"]);
  });

  it("says on each turn the feed its host reads", () => {
    const { relay, turns } = recordedRelay();
    relay.reconcileRelays(
      relaysThrough([
        personComputer("relay-a"),
        teamComputer("relay-b", "launch"),
      ]),
    );
    relay.attach();

    turns[0].report("unreachable");

    expect(turns.map((turn) => turn.feed)).toEqual(["person", "team:launch"]);
  });

  it("begins a new turn with the new feed when the feed of the host in use changes", () => {
    const { relay, turns, closedHostIds } = recordedRelay();
    relay.reconcileRelays(relaysThrough([personComputer("relay-a")]));
    relay.attach();

    relay.reconcileRelays(relaysThrough([teamComputer("relay-a", "launch")]));

    expect(closedHostIds).toEqual(["relay-a"]);
    expect(turns[0].isCurrent()).toBe(false);
    expect(turns.map((turn) => turn.feed)).toEqual(["person", "team:launch"]);
  });

  it("asks a refused host again once its feed changes", () => {
    const { relay, turns } = recordedRelay();
    relay.reconcileRelays(relaysThrough([personComputer("relay-a")]));
    relay.attach();
    turns[0].report("unsupported");

    relay.reconcileRelays(relaysThrough([teamComputer("relay-a", "launch")]));

    expect(turns.map((turn) => turn.feed)).toEqual(["person", "team:launch"]);
    expect(turns[1].isCurrent()).toBe(true);
  });

  it("leaves the turn alone when another host's feed changes", () => {
    const { relay, turns, closedHostIds } = recordedRelay();
    relay.reconcileRelays(
      relaysThrough([personComputer("relay-a"), personComputer("relay-b")]),
    );
    relay.attach();

    relay.reconcileRelays(
      relaysThrough([
        personComputer("relay-a"),
        teamComputer("relay-b", "launch"),
      ]),
    );

    expect(closedHostIds).toEqual([]);
    expect(turns).toHaveLength(1);
    expect(turns[0].isCurrent()).toBe(true);
  });

  it("keeps a host in use that is not among the successors while its feed is the same", () => {
    const { relay, turns, closedHostIds } = recordedRelay();
    relay.reconcileRelays(relaysThrough([personComputer("relay-a")]));
    relay.attach();

    relay.reconcileSuccessors({
      hostIds: ["relay-c"],
      readinessKeys: new Map(),
      feeds: KNOWN_RELAYS.feeds,
    });

    expect(closedHostIds).toEqual([]);
    expect(turns[0].isCurrent()).toBe(true);
  });

  it.each([
    {
      now: "reads another feed",
      computers: [teamComputer("relay-a", "launch")],
    },
    { now: "has no feed any more", computers: [] },
  ])(
    "gives way to the successors when the host in use $now",
    ({ computers }) => {
      const { relay, turns, closedHostIds } = recordedRelay();
      relay.reconcileRelays(relaysThrough([personComputer("relay-a")]));
      relay.attach();

      relay.reconcileSuccessors({
        hostIds: ["relay-c"],
        readinessKeys: new Map(),
        feeds: commGraphFeedsOf([...computers, personComputer("relay-c")]),
      });

      expect(closedHostIds).toEqual(["relay-a"]);
      expect(turns.map((turn) => turn.hostId)).toEqual(["relay-a", "relay-c"]);
    },
  );

  it("is not exhausted while a redialled host's stream is closing", () => {
    const { relay, turns, closedHostIds, exhaustedAtClose } = recordedRelay();
    listHosts(relay, ["relay-a", "relay-b"]);
    relay.attach();

    relay.redialHosts(["relay-a"]);

    expect(closedHostIds).toEqual(["relay-a"]);
    expect(exhaustedAtClose).toEqual([false]);
    expect(relay.getRelayHostId()).toBe("relay-a");
    expect(turns.map((turn) => turn.hostId)).toEqual(["relay-a", "relay-a"]);
  });

  it("is not exhausted while a stream that stayed reconnecting is closing", () => {
    vi.useFakeTimers();
    const { relay, turns, closedHostIds, exhaustedAtClose } = recordedRelay();
    listHosts(relay, ["relay-a", "relay-b"]);
    relay.attach();
    turns[0].report("unreachable");
    turns[1].report("reconnecting");

    vi.advanceTimersByTime(15_000);

    expect(closedHostIds).toEqual(["relay-a", "relay-b"]);
    expect(exhaustedAtClose).toEqual([false, false]);
    expect(relay.getRelayHostId()).toBe("relay-a");
    expect(turns.map((turn) => turn.hostId)).toEqual([
      "relay-a",
      "relay-b",
      "relay-a",
    ]);
  });
});

describe("CommGraphCloudSubscriptionManager and its relay", () => {
  it("takes nothing more from a relay that gave way", () => {
    const requests: CommGraphCloudSubscriptionRequest[] = [];
    const manager = new CommGraphCloudSubscriptionManager(
      "epic-1",
      (request) => {
        requests.push(request);
        return { close: () => undefined };
      },
      () => undefined,
      { dataCommitWindowMs: 0, refusedForAll: false },
    );
    manager.reconcileRelays(
      relaysThrough([personComputer("relay-a"), personComputer("relay-b")]),
    );
    manager.attach();
    const stale = requests[0].handlers;
    stale.onSnapshot([armEvent("event-10", 10)], 10, null);
    stale.onStatus("unreachable");
    expect(requests.map((request) => request.hostId)).toEqual([
      "relay-a",
      "relay-b",
    ]);
    const before = manager.getSnapshot();

    stale.onAvailability("available");
    expect(manager.getSnapshot()).toBe(before);
    expect(manager.getAvailability()).toBe("pending");

    stale.onSnapshot([armEvent("event-11", 11)], 11, null);
    expect(manager.getSnapshot()).toBe(before);

    stale.onEvent(armEvent("event-12", 12));
    expect(manager.getSnapshot()).toBe(before);

    stale.onCaughtUp({ ingestVersion: 13, eventId: "event-13" }, 13);
    expect(manager.getSnapshot()).toBe(before);
    expect(requests[1].readSinceCursor()).toEqual({
      ingestVersion: 10,
      eventId: "event-10",
    });
  });

  it("still says history is caught up while detach closes the stream, and not afterwards", () => {
    const requests: CommGraphCloudSubscriptionRequest[] = [];
    const caughtUpAtClose: boolean[] = [];
    const manager: CommGraphCloudSubscriptionManager =
      new CommGraphCloudSubscriptionManager(
        "epic-1",
        (request) => {
          requests.push(request);
          return {
            close: () => {
              caughtUpAtClose.push(manager.isInitialHistoryCaughtUp());
            },
          };
        },
        () => undefined,
        { dataCommitWindowMs: 0, refusedForAll: false },
      );
    manager.reconcileRelays(relaysThrough([personComputer("relay-a")]));
    manager.attach();
    const { handlers } = requests[0];
    handlers.onAvailability("available");
    handlers.onSnapshot([armEvent("event-10", 10)], 10, null);
    handlers.onCaughtUp({ ingestVersion: 10, eventId: "event-10" }, 10);
    expect(manager.isInitialHistoryCaughtUp()).toBe(true);

    manager.detach();

    expect(caughtUpAtClose).toEqual([true]);
    expect(manager.isInitialHistoryCaughtUp()).toBe(false);
    expect(manager.getSnapshot().historyCaughtUp).toBe(false);
  });
});
