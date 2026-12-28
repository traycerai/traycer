import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetHostConnectionRegistryForTest } from "@traycer-clients/shared/host-client/host-connection-registry";
import type { HostCommunicationGraphCloudFeedEvent } from "@traycer/protocol/host/epic/communication-graph";
import {
  ArmSession,
  PoolArmClient,
  armEvent,
  eventsFrame,
} from "@/hooks/environment/__tests__/arm-pool-test-support";
import {
  publishEnvironmentArmScope,
  reopenEnvironmentArms,
  useEnvironmentArmGraphEvents,
} from "@/hooks/environment/use-environment-arms";
import type { EnvironmentArmGraph } from "@/lib/comm-graph/compose-comm-graph-events";
import { useAuthStore } from "@/stores/auth/auth-store";

const EPIC_ID = "epic-test";
const FIRST_ENVIRONMENT = "environment-first";
const SECOND_ENVIRONMENT = "environment-second";
const FIRST_TEAM = "team-first";
const VIEWER_ID = "viewer-1";

/** The messages of every environment, in the environments' order. */
function eventIds({ histories }: EnvironmentArmGraph): ReadonlyArray<string> {
  return histories.flatMap(({ events }) =>
    events.map((event) => event.eventId),
  );
}

describe("useEnvironmentArmGraphEvents history gate", () => {
  let pool: PoolArmClient;

  function opensOf(environmentId: string): number[] {
    return pool.subscribes.flatMap((subscribe, index) =>
      typeof subscribe.params === "object" &&
      subscribe.params !== null &&
      "environmentId" in subscribe.params &&
      subscribe.params.environmentId === environmentId
        ? [index]
        : [],
    );
  }

  /** The stream each environment's arm holds now: its latest open. */
  function armOf(environmentId: string): ArmSession {
    const opens = opensOf(environmentId);
    return pool.armSessions[opens[opens.length - 1]];
  }

  beforeEach(() => {
    pool = new PoolArmClient();
    useAuthStore.setState({
      contextMetadata: { userId: VIEWER_ID, username: "Viewer" },
    });
    publishEnvironmentArmScope(
      {
        poolHostId: "pool-host-id",
        client: pool,
        viewerId: VIEWER_ID,
        environmentIds: [FIRST_ENVIRONMENT, SECOND_ENVIRONMENT],
        environmentIdByTeamId: new Map([
          [FIRST_TEAM, FIRST_ENVIRONMENT],
          ["team-second", SECOND_ENVIRONMENT],
        ]),
        supported: new Set(["environment.communicationGraph.subscribe"]),
      },
      "ready",
      false,
    );
  });

  afterEach(() => {
    publishEnvironmentArmScope(null, "ready", false);
    useAuthStore.getState().setSignedOut();
    resetHostConnectionRegistryForTest();
  });

  it("is settled only once every environment's arm has reached its head, however many pages it took", () => {
    const view = renderHook(() => useEnvironmentArmGraphEvents(EPIC_ID));
    expect(pool.armSessions).toHaveLength(2);
    expect(view.result.current.histories.map(({ events }) => events)).toEqual([
      [],
      [],
    ]);
    expect(view.result.current).toMatchObject({
      historySettled: false,
      pending: false,
      failed: false,
      arrivals: [],
    });

    // The second arm reaches its head at once; the first, delayed, has sent
    // nothing yet.
    act(() => {
      armOf(SECOND_ENVIRONMENT).emit(
        eventsFrame({
          epicId: EPIC_ID,
          generation: 0,
          events: [armEvent("second-1", 3)],
          caughtUp: true,
        }),
        null,
      );
    });
    expect(eventIds(view.result.current)).toEqual(["second-1"]);
    expect(view.result.current.historySettled).toBe(false);

    // The first arm's first page is not its head yet.
    act(() => {
      armOf(FIRST_ENVIRONMENT).emit(
        eventsFrame({
          epicId: EPIC_ID,
          generation: 0,
          events: [armEvent("first-1", 1)],
          caughtUp: false,
        }),
        null,
      );
    });
    expect(eventIds(view.result.current)).toEqual(["first-1", "second-1"]);
    expect(view.result.current.historySettled).toBe(false);

    act(() => {
      armOf(FIRST_ENVIRONMENT).emit(
        eventsFrame({
          epicId: EPIC_ID,
          generation: 0,
          events: [armEvent("first-2", 2)],
          caughtUp: true,
        }),
        null,
      );
    });
    expect(eventIds(view.result.current)).toEqual([
      "first-1",
      "first-2",
      "second-1",
    ]);
    expect(view.result.current.historySettled).toBe(true);
  });

  it("stays settled through a later frame that is not, as a redial's gap is", () => {
    const view = renderHook(() => useEnvironmentArmGraphEvents(EPIC_ID));
    act(() => {
      armOf(FIRST_ENVIRONMENT).emit(
        eventsFrame({
          epicId: EPIC_ID,
          generation: 0,
          events: [armEvent("first-1", 1)],
          caughtUp: true,
        }),
        null,
      );
      armOf(SECOND_ENVIRONMENT).emit(
        eventsFrame({
          epicId: EPIC_ID,
          generation: 0,
          events: [armEvent("second-1", 2)],
          caughtUp: true,
        }),
        null,
      );
    });
    expect(view.result.current.historySettled).toBe(true);

    act(() => {
      armOf(FIRST_ENVIRONMENT).emit(
        eventsFrame({
          epicId: EPIC_ID,
          generation: 0,
          events: [armEvent("first-2", 3)],
          caughtUp: false,
        }),
        null,
      );
    });

    expect(eventIds(view.result.current)).toContain("first-2");
    expect(view.result.current.historySettled).toBe(true);
  });

  it("counts an arm the pool ended as settled, with no events from it", () => {
    const view = renderHook(() => useEnvironmentArmGraphEvents(EPIC_ID));
    act(() => {
      armOf(FIRST_ENVIRONMENT).emit(
        eventsFrame({
          epicId: EPIC_ID,
          generation: 0,
          events: [armEvent("first-1", 1)],
          caughtUp: true,
        }),
        null,
      );
    });
    expect(view.result.current.historySettled).toBe(false);

    // The task is not attached to the second environment: its arm is refused.
    act(() => {
      armOf(SECOND_ENVIRONMENT).forbid();
    });

    expect(eventIds(view.result.current)).toEqual(["first-1"]);
    expect(view.result.current.historySettled).toBe(true);

    // On the same connection the answer stands, for another reader too.
    renderHook(() => useEnvironmentArmGraphEvents(EPIC_ID));
    expect(opensOf(SECOND_ENVIRONMENT)).toHaveLength(1);
  });

  it("starts an arm the pool ended over when the task is attached to it, and is settled again only once the fresh history is in", () => {
    const view = renderHook(() => useEnvironmentArmGraphEvents(EPIC_ID));
    // The task is not attached to the first environment yet: its arm is
    // refused, and the second environment's history is in.
    act(() => {
      armOf(FIRST_ENVIRONMENT).forbid();
      armOf(SECOND_ENVIRONMENT).emit(
        eventsFrame({
          epicId: EPIC_ID,
          generation: 0,
          events: [armEvent("second-1", 1)],
          caughtUp: true,
        }),
        null,
      );
    });
    expect(view.result.current.historySettled).toBe(true);

    act(() => {
      reopenEnvironmentArms(FIRST_TEAM, EPIC_ID);
    });

    expect(view.result.current.historySettled).toBe(false);
    const opens = opensOf(FIRST_ENVIRONMENT);
    expect(opens).toHaveLength(2);
    expect(pool.subscribes[opens[1]].params).toMatchObject({
      environmentId: FIRST_ENVIRONMENT,
      epicId: EPIC_ID,
      sinceCursor: null,
    });

    act(() => {
      armOf(FIRST_ENVIRONMENT).emit(
        eventsFrame({
          epicId: EPIC_ID,
          generation: 0,
          events: [armEvent("first-1", 2)],
          caughtUp: false,
        }),
        null,
      );
    });
    expect(eventIds(view.result.current)).toEqual(["first-1", "second-1"]);
    expect(view.result.current.historySettled).toBe(false);

    act(() => {
      armOf(FIRST_ENVIRONMENT).emit(
        eventsFrame({
          epicId: EPIC_ID,
          generation: 0,
          events: [armEvent("first-2", 3)],
          caughtUp: true,
        }),
        null,
      );
    });
    expect(eventIds(view.result.current)).toEqual([
      "first-1",
      "first-2",
      "second-1",
    ]);
    expect(view.result.current.historySettled).toBe(true);
  });

  it("starts an arm that is read over when the task is attached to it anew", () => {
    const view = renderHook(() => useEnvironmentArmGraphEvents(EPIC_ID));
    const bring = (
      events: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
    ): void =>
      act(() =>
        armOf(FIRST_ENVIRONMENT).emit(
          eventsFrame({
            epicId: EPIC_ID,
            generation: 0,
            events,
            caughtUp: true,
          }),
          null,
        ),
      );
    bring([armEvent("before", 90)]);
    const { lifetime } = view.result.current.histories[0];
    expect(lifetime).not.toBeNull();

    act(() => reopenEnvironmentArms(FIRST_TEAM, EPIC_ID));

    const opens = opensOf(FIRST_ENVIRONMENT);
    expect(opens).toHaveLength(2);
    expect(pool.subscribes[opens[1]].params).toMatchObject({
      sinceCursor: null,
    });
    expect(view.result.current.histories[0]).toMatchObject({
      events: [],
      cursor: null,
      lifetime: null,
    });

    bring([armEvent("after", 3)]);
    expect(eventIds(view.result.current)).toEqual(["after"]);
    expect(view.result.current.histories[0].lifetime).not.toBe(lifetime);
  });

  it("reports a live message alone as an arrival, not the history nor what a redial made up for", () => {
    const view = renderHook(() => useEnvironmentArmGraphEvents(EPIC_ID));
    const arm = armOf(FIRST_ENVIRONMENT);
    const bring = (
      events: ReadonlyArray<HostCommunicationGraphCloudFeedEvent>,
      caughtUp: boolean,
    ): void =>
      act(() =>
        arm.emit(
          eventsFrame({
            epicId: EPIC_ID,
            generation: 0,
            events,
            caughtUp,
          }),
          null,
        ),
      );
    const arrivals = () =>
      view.result.current.arrivals.map(({ event }) => event.eventId);

    bring([armEvent("history-1", 1)], false);
    bring([armEvent("history-2", 2)], true);
    expect(arrivals()).toEqual([]);

    bring([armEvent("live-1", 3), armEvent("live-2", 4)], true);
    expect(arrivals()).toEqual(["live-2"]);

    bring([{ ...armEvent("uploaded", 5), historicalUpload: true }], true);
    expect(arrivals()).toEqual(["live-2"]);

    act(() => {
      arm.emitStatus("reconnecting");
      arm.emitStatus("open");
    });
    bring([], false);
    bring([armEvent("missed", 6)], false);
    bring([], true);
    expect(eventIds(view.result.current)).toContain("missed");
    expect(arrivals()).toEqual(["live-2"]);

    bring([armEvent("live-3", 7)], true);
    expect(arrivals()).toEqual(["live-3"]);
  });

  it("is pending exactly while the published scope says which arms there are is unknown", () => {
    publishEnvironmentArmScope(null, "ready", false);
    const view = renderHook(() => useEnvironmentArmGraphEvents(EPIC_ID));
    expect(view.result.current.pending).toBe(false);

    act(() => publishEnvironmentArmScope(null, "ready", true));
    expect(view.result.current.pending).toBe(true);

    act(() => publishEnvironmentArmScope(null, "ready", false));
    expect(view.result.current.pending).toBe(false);
  });

  it("is settled with no arm to read", () => {
    publishEnvironmentArmScope(null, "ready", false);

    const view = renderHook(() => useEnvironmentArmGraphEvents(EPIC_ID));

    expect(view.result.current).toEqual({
      histories: [],
      historySettled: true,
      pending: false,
      failed: false,
      arrivals: [],
    });
  });
});
