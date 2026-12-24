import { notificationBody } from "@/lib/notifications/reply-body";
import { outdatedTimeout } from "y-protocols/awareness";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  __resetAgentActivityStoreForTests,
  __setHostAgentActivityHealthForTests,
  __setHostAgentActivityStateForTests,
  agentActivityPlaneAnswers,
  agentActivityPlaneCoversHost,
  agentActivityPlaneSpansFleet,
  getEpicAgentActivity,
  getEpicAgentActivityWithFleetCarry,
  noteAgentActivityConnectionStatus,
  useAgentActivityStore,
  useEpicAgentActivity,
  subscribeAgentActivityPlaneHealth,
} from "@/stores/agent-activity-store";
import { act, cleanup, renderHook } from "@testing-library/react";

/**
 * `agentActivityPlaneAnswers` / `subscribeAgentActivityPlaneHealth` in
 * isolation - the epic session registry's cap-eviction guard
 * (`epicIsBusy`/`session-registry.ts`) is the consumer these exist for, and
 * that file's own suite exercises them through the registry. This file pins
 * the predicate's truth table and the health subscription's edge-triggering
 * directly, without a registry in the loop.
 *
 * The store is keyed by host, so every fixture names the slice it writes. A
 * predicate's answer is the OR over slices; the second-host cases below pin
 * what that means when one host answers and another does not.
 */

const HOST_A = "host-a";
const HOST_B = "host-b";

it("ignores doing-only wire changes, reuses run fields, and reattests a replay", () => {
  const frame = (working: string[], doing: string) => {
    __setHostAgentActivityStateForTests(
      HOST_A,
      { epic: { working, turn: ["a"], doing: { a: doing } } },
      "local",
      null,
    );
  };
  frame(["a"], "Reading");

  const { result } = renderHook(() => useEpicAgentActivity("epic"));
  const selected = result.current;
  const original = getEpicAgentActivity("epic");

  const stateBeforeDoingOnly = useAgentActivityStore.getState();
  act(() => {
    frame(["a"], "Writing");
  });
  expect(useAgentActivityStore.getState()).toBe(stateBeforeDoingOnly);
  expect(result.current).toBe(selected);

  act(() => {
    frame(["a", "new"], "Writing");
  });
  const changedMembership = getEpicAgentActivity("epic");
  expect(result.current).not.toBe(selected);
  expect(result.current.working).toEqual(new Set(["a", "new"]));
  expect(changedMembership.turn).toBe(original.turn);

  act(() => {
    noteAgentActivityConnectionStatus(HOST_A, "reconnecting", null, null);
    noteAgentActivityConnectionStatus(HOST_A, "open", null, null);
  });
  const host = () => useAgentActivityStore.getState().byHost.get(HOST_A);
  expect(host()?.stateFrameSeenThisEpoch).toBe(false);
  act(() => {
    frame(["a", "new"], "Writing");
  });
  expect(host()?.stateFrameSeenThisEpoch).toBe(true);
  expect(getEpicAgentActivity("epic")).toBe(changedMembership);
});

afterEach(() => {
  cleanup();
  __resetAgentActivityStoreForTests();
  vi.useRealTimers();
});

it("updates a reply in place as work and expected replies settle", () => {
  const body = () =>
    notificationBody(
      {
        body: "Sam • Deployed",
        payload: {
          kind: "chat",
          hostId: HOST_A,
          chatId: "sam",
          epicId: "epic",
          personReply: { blockId: "reply" },
        },
      },
      useAgentActivityStore.getState().byHost,
    );
  expect(body()).toBe("Sam • Deployed");
  __setHostAgentActivityHealthForTests(HOST_B, {
    connectionStatus: "open",
    servedBy: "cloud",
    stateFrameSeenThisEpoch: true,
    cloudSyncStatus: "connected",
  });
  __setHostAgentActivityStateForTests(
    HOST_B,
    { epic: { working: [], turn: [], awaitingReplies: ["sam"] } },
    "cloud",
    "connected",
  );
  expect(body()).toBe("Waiting on another agent • Sam • Deployed");
  __setHostAgentActivityHealthForTests(HOST_A, {
    connectionStatus: "open",
    servedBy: "local",
    stateFrameSeenThisEpoch: true,
    cloudSyncStatus: null,
  });
  const frame = (working: string[], awaitingReplies: string[]) => {
    __setHostAgentActivityStateForTests(
      HOST_A,
      { epic: { working, turn: [], awaitingReplies } },
      "local",
      null,
    );
  };
  frame(["sam"], ["sam"]);
  expect(body()).toBe("Still working • Sam • Deployed");
  frame([], ["sam"]);
  expect(body()).toBe("Waiting on another agent • Sam • Deployed");
  frame([], []);
  expect(body()).toBe("Done • Sam • Deployed");
});

describe("agentActivityPlaneAnswers", () => {
  it("is false while the stream is closed", () => {
    __setHostAgentActivityHealthForTests(HOST_A, {
      connectionStatus: "closed",
      servedBy: "cloud",
      stateFrameSeenThisEpoch: true,
      cloudSyncStatus: "connected",
    });

    expect(agentActivityPlaneAnswers()).toBe(false);
  });

  it("is false while the stream is open but has not delivered a state frame of its OWN", () => {
    // `servedBy` non-null is deliberately part of the fixture: it is what a
    // replacement epoch inherits from the one it replaced, so a predicate
    // reading it would vouch here while the union on record is the old
    // epoch's. Only the frame marker separates the two.
    __setHostAgentActivityHealthForTests(HOST_A, {
      connectionStatus: "open",
      servedBy: "cloud",
      stateFrameSeenThisEpoch: false,
      cloudSyncStatus: null,
    });

    expect(agentActivityPlaneAnswers()).toBe(false);
  });

  it("is true once the stream is open, this epoch has a frame, and the cloud status makes no claim", () => {
    __setHostAgentActivityHealthForTests(HOST_A, {
      connectionStatus: "open",
      servedBy: "local",
      stateFrameSeenThisEpoch: true,
      cloudSyncStatus: null,
    });

    expect(agentActivityPlaneAnswers()).toBe(true);
  });

  it("is true when the host's cloud link is connected", () => {
    __setHostAgentActivityHealthForTests(HOST_A, {
      connectionStatus: "open",
      servedBy: "cloud",
      stateFrameSeenThisEpoch: true,
      cloudSyncStatus: "connected",
    });

    expect(agentActivityPlaneAnswers()).toBe(true);
  });

  it("is false while the host's cloud link is reconnecting", () => {
    __setHostAgentActivityHealthForTests(HOST_A, {
      connectionStatus: "open",
      servedBy: "cloud",
      stateFrameSeenThisEpoch: true,
      cloudSyncStatus: "reconnecting",
    });

    expect(agentActivityPlaneAnswers()).toBe(false);
  });

  it("is false while the host's cloud link is disconnected", () => {
    __setHostAgentActivityHealthForTests(HOST_A, {
      connectionStatus: "open",
      servedBy: "cloud",
      stateFrameSeenThisEpoch: true,
      cloudSyncStatus: "disconnected",
    });

    expect(agentActivityPlaneAnswers()).toBe(false);
  });

  it("is true when one host answers even though another host's stream is down", () => {
    __setHostAgentActivityHealthForTests(HOST_A, {
      connectionStatus: "open",
      servedBy: "local",
      stateFrameSeenThisEpoch: true,
      cloudSyncStatus: null,
    });
    __setHostAgentActivityHealthForTests(HOST_B, {
      connectionStatus: "closed",
      servedBy: null,
      stateFrameSeenThisEpoch: false,
      cloudSyncStatus: null,
    });

    // The plane can speak - for host A. Whether it can speak for host B is
    // `agentActivityPlaneCoversHost`'s question, pinned below.
    expect(agentActivityPlaneAnswers()).toBe(true);
    expect(agentActivityPlaneCoversHost(HOST_A)).toBe(true);
    expect(agentActivityPlaneCoversHost(HOST_B)).toBe(false);
  });
});

describe("subscribeAgentActivityPlaneHealth", () => {
  it("fires once per flip and stays silent on a same-state update", () => {
    __setHostAgentActivityHealthForTests(HOST_A, {
      connectionStatus: "closed",
      servedBy: null,
      cloudSyncStatus: null,
    });

    let callCount = 0;
    const unsubscribe = subscribeAgentActivityPlaneHealth(() => {
      callCount += 1;
    });

    // Still false: connectionStatus moved but the answer did not.
    __setHostAgentActivityHealthForTests(HOST_A, {
      connectionStatus: "connecting",
    });
    expect(callCount).toBe(0);

    // False -> true.
    __setHostAgentActivityHealthForTests(HOST_A, {
      connectionStatus: "open",
      servedBy: "local",
      stateFrameSeenThisEpoch: true,
    });
    expect(callCount).toBe(1);

    // Still true, and still narrow: a working-set change moves neither
    // predicate, and this subscription is not the one that reports it.
    __setHostAgentActivityHealthForTests(HOST_A, {
      byEpic: new Map([
        [
          "epic-1",
          {
            working: new Set(["agent-1"]),
            turn: new Set<string>(),
          },
        ],
      ]),
    });
    expect(callCount).toBe(1);

    // Narrow -> fleet-wide, with the answer unchanged at true. The cap's busy
    // gate reads both predicates, so a consumer not woken here would sit on
    // "cannot speak for this session" until an unrelated write. A merged
    // host flips `servedBy` and the stamp in the same frame; the stamp alone
    // would still be narrow.
    __setHostAgentActivityHealthForTests(HOST_A, {
      servedBy: "cloud",
      cloudSyncStatus: "connected",
    });
    expect(callCount).toBe(2);

    // True -> false.
    __setHostAgentActivityHealthForTests(HOST_A, {
      connectionStatus: "closed",
    });
    expect(callCount).toBe(3);

    unsubscribe();
    // Unsubscribed: a further flip must not be observed.
    __setHostAgentActivityHealthForTests(HOST_A, {
      connectionStatus: "open",
      servedBy: "local",
      stateFrameSeenThisEpoch: true,
    });
    expect(callCount).toBe(3);
  });
});

describe("agentActivityPlaneSpansFleet", () => {
  it("is false for a cloud-served frame that carries no stamp", () => {
    // `agent.activity.subscribe@1.0` predates `cloudSyncStatus`, so a host on
    // that minor sends `servedBy: "cloud"` with an absent stamp whether or
    // not its cloud link is up - reading `servedBy` as fleet-wide would trust
    // exactly the frame that cannot report the loss.
    __setHostAgentActivityHealthForTests(HOST_A, {
      connectionStatus: "open",
      stateFrameSeenThisEpoch: true,
      servedBy: "cloud",
      cloudSyncStatus: null,
    });

    expect(agentActivityPlaneSpansFleet()).toBe(false);
  });

  it("is true for a cloud-served frame whose host attests a connected cloud link", () => {
    __setHostAgentActivityHealthForTests(HOST_A, {
      connectionStatus: "open",
      stateFrameSeenThisEpoch: true,
      servedBy: "cloud",
      cloudSyncStatus: "connected",
    });

    expect(agentActivityPlaneSpansFleet()).toBe(true);
  });

  it("is false for a local plane even when its stamp says connected", () => {
    // A merged-plane host reports `servedBy: "cloud"` the moment its union
    // reaches the other hosts, and `"local"` under the REAL link stamp while
    // it does not - so `"local"` is narrow whatever the stamp says. Before the
    // merged plane this pairing was fleet-spanning; that reading would trust
    // a frame that carries only this machine's agents.
    __setHostAgentActivityHealthForTests(HOST_A, {
      connectionStatus: "open",
      stateFrameSeenThisEpoch: true,
      servedBy: "local",
      cloudSyncStatus: "connected",
    });

    expect(agentActivityPlaneAnswers()).toBe(true);
    expect(agentActivityPlaneSpansFleet()).toBe(false);
    expect(agentActivityPlaneCoversHost(HOST_A)).toBe(true);
    expect(agentActivityPlaneCoversHost(HOST_B)).toBe(false);
  });

  it("is false for a local plane with no cloud claim", () => {
    // NO CLAIM, not "connected": a host with no cloud link, or one too old to
    // stamp the field, reports the agents it can see and no others.
    __setHostAgentActivityHealthForTests(HOST_A, {
      connectionStatus: "open",
      stateFrameSeenThisEpoch: true,
      servedBy: "local",
      cloudSyncStatus: null,
    });

    expect(agentActivityPlaneSpansFleet()).toBe(false);
  });

  it("is false for a local plane whose cloud link is reconnecting", () => {
    __setHostAgentActivityHealthForTests(HOST_A, {
      connectionStatus: "open",
      stateFrameSeenThisEpoch: true,
      servedBy: "local",
      cloudSyncStatus: "reconnecting",
    });

    expect(agentActivityPlaneSpansFleet()).toBe(false);
  });

  it("does not let a stale connected stamp on a dropped stream vouch for the fleet", () => {
    // Host A dropped to `reconnecting` in place, which keeps its last stamp
    // but withdraws its attestation; host B is answering narrowly. With one
    // flat slice the caller's `agentActivityPlaneAnswers` gate excluded A's
    // stamp; with two, only an ANSWERING slice's stamp may count.
    __setHostAgentActivityHealthForTests(HOST_A, {
      connectionStatus: "reconnecting",
      stateFrameSeenThisEpoch: false,
      servedBy: "cloud",
      cloudSyncStatus: "connected",
    });
    __setHostAgentActivityHealthForTests(HOST_B, {
      connectionStatus: "open",
      stateFrameSeenThisEpoch: true,
      servedBy: "local",
      cloudSyncStatus: null,
    });

    expect(agentActivityPlaneAnswers()).toBe(true);
    expect(agentActivityPlaneSpansFleet()).toBe(false);
    expect(agentActivityPlaneCoversHost(HOST_A)).toBe(false);
  });
});

describe("agentActivityPlaneCoversHost", () => {
  it("covers any host once the union spans the fleet", () => {
    __setHostAgentActivityHealthForTests(HOST_A, {
      connectionStatus: "open",
      stateFrameSeenThisEpoch: true,
      servedBy: "cloud",
      cloudSyncStatus: "connected",
    });

    expect(agentActivityPlaneCoversHost(HOST_A)).toBe(true);
    // A fleet-wide union proves every host, not only the one that built it.
    expect(agentActivityPlaneCoversHost(HOST_B)).toBe(true);
  });

  it("covers only the serving host while the union is narrow", () => {
    __setHostAgentActivityHealthForTests(HOST_A, {
      connectionStatus: "open",
      stateFrameSeenThisEpoch: true,
      servedBy: "local",
      cloudSyncStatus: null,
    });

    expect(agentActivityPlaneCoversHost(HOST_A)).toBe(true);
    expect(agentActivityPlaneCoversHost(HOST_B)).toBe(false);
  });

  it("covers no host once the serving connection has fully closed", () => {
    // Driven through the real setter, not hand-set to the post-close shape:
    // a future `closed` branch that stopped withdrawing the attestation
    // would still pass a fixture that assumes the withdrawal already
    // happened.
    __setHostAgentActivityHealthForTests(HOST_A, {
      connectionStatus: "open",
      stateFrameSeenThisEpoch: true,
      servedBy: "local",
      cloudSyncStatus: null,
    });
    expect(agentActivityPlaneCoversHost(HOST_A)).toBe(true);

    noteAgentActivityConnectionStatus(HOST_A, "closed", null, null);

    // `host-a`, the union's own former host, reads uncovered rather than
    // stale now that the connection that attested it is gone.
    expect(agentActivityPlaneCoversHost(HOST_A)).toBe(false);
  });
});

describe("fleet carry", () => {
  const EPIC = "epic-1";
  const REMOTE = "agent-remote";
  const OWN = "agent-own";

  function sendFleetFrame(working: readonly string[]): void {
    __setHostAgentActivityStateForTests(
      HOST_A,
      { [EPIC]: { working: [...working], turn: [] } },
      "cloud",
      "connected",
    );
  }

  function sendNarrowFrame(
    working: readonly string[],
    cloudSyncStatus: "disconnected" | "reconnecting",
  ): void {
    __setHostAgentActivityStateForTests(
      HOST_A,
      { [EPIC]: { working: [...working], turn: [] } },
      "local",
      cloudSyncStatus,
    );
  }

  function carriedWorking(): string[] {
    return [...getEpicAgentActivityWithFleetCarry(EPIC).working].sort();
  }

  function attestedWorking(): string[] {
    return [...getEpicAgentActivity(EPIC).working].sort();
  }

  it("keeps an agent a narrow frame leaves out in the carried read only", () => {
    sendFleetFrame([REMOTE]);
    sendNarrowFrame([], "disconnected");

    expect(carriedWorking()).toEqual([REMOTE]);
    expect(attestedWorking()).toEqual([]);
  });

  it("drops the carried agent with the next fleet-spanning frame that leaves it out", () => {
    sendFleetFrame([REMOTE]);
    sendNarrowFrame([], "disconnected");

    sendFleetFrame([]);

    expect(carriedWorking()).toEqual([]);
  });

  it("drops the carried agent once the carry outlives outdatedTimeout and not before", () => {
    vi.useFakeTimers();
    sendFleetFrame([REMOTE]);
    sendNarrowFrame([], "reconnecting");

    vi.advanceTimersByTime(outdatedTimeout - 1);
    expect(carriedWorking()).toEqual([REMOTE]);

    vi.advanceTimersByTime(1);
    expect(carriedWorking()).toEqual([]);
  });

  it("keeps carried activity identity through repeated narrow frames and unrelated task changes", () => {
    vi.useFakeTimers();
    sendFleetFrame([REMOTE, OWN]);
    sendNarrowFrame([OWN], "reconnecting");
    const carried = getEpicAgentActivityWithFleetCarry(EPIC);
    expect(carried.working).toEqual(new Set([OWN, REMOTE]));

    const elapsed = Math.floor(outdatedTimeout / 2);
    vi.advanceTimersByTime(elapsed);
    sendNarrowFrame([OWN], "reconnecting");
    expect(getEpicAgentActivityWithFleetCarry(EPIC)).toBe(carried);

    __setHostAgentActivityStateForTests(
      HOST_A,
      {
        [EPIC]: { working: [OWN], turn: [] },
        "another-task": { working: ["unrelated"], turn: [] },
      },
      "local",
      "reconnecting",
    );
    expect(getEpicAgentActivityWithFleetCarry(EPIC)).toBe(carried);

    vi.advanceTimersByTime(outdatedTimeout - elapsed - 1);
    expect(getEpicAgentActivityWithFleetCarry(EPIC)).toBe(carried);
    vi.advanceTimersByTime(1);
    expect(getEpicAgentActivityWithFleetCarry(EPIC).working).toEqual(
      new Set([OWN]),
    );
  });

  it("follows a narrow frame for the agents it names, so an own agent a later narrow frame omits is gone", () => {
    sendFleetFrame([REMOTE, OWN]);
    sendNarrowFrame([OWN], "disconnected");
    expect(carriedWorking()).toEqual([OWN, REMOTE]);

    sendNarrowFrame([], "disconnected");

    expect(carriedWorking()).toEqual([REMOTE]);
  });

  it("drops the carry when the stream closes for good", () => {
    sendFleetFrame([REMOTE]);
    sendNarrowFrame([], "disconnected");

    // Not a `fatalError`, so `isReopenableHostStreamClose` is false.
    noteAgentActivityConnectionStatus(
      HOST_A,
      "closed",
      { kind: "caller" },
      null,
    );

    expect(carriedWorking()).toEqual([]);
  });

  it("drops the carry when the host is reset", () => {
    sendFleetFrame([REMOTE]);
    sendNarrowFrame([], "disconnected");

    useAgentActivityStore.getState().resetHost(HOST_A);

    expect(carriedWorking()).toEqual([]);
  });

  it("keeps carrying across a reopenable close that precedes the narrow frame", () => {
    sendFleetFrame([REMOTE]);
    // The slice keeps its rows across this close, so the fleet-spanning union
    // is still the one on record when the narrow frame arrives.
    noteAgentActivityConnectionStatus(
      HOST_A,
      "closed",
      {
        kind: "fatalError",
        signInVerdict: null,
        details: {
          code: "TRANSPORT_LOST",
          reason: "socket dropped",
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
      },
      null,
    );

    sendNarrowFrame([], "disconnected");

    expect(carriedWorking()).toEqual([REMOTE]);
  });

  it("returns one object for repeated reads of the same epic while a carry is held", () => {
    sendFleetFrame([REMOTE]);
    sendNarrowFrame([], "disconnected");

    expect(getEpicAgentActivityWithFleetCarry(EPIC)).toBe(
      getEpicAgentActivityWithFleetCarry(EPIC),
    );
  });
});
