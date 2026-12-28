import { afterEach, expect, it } from "vitest";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { armEvent } from "@/hooks/environment/__tests__/arm-pool-test-support";
import {
  graphPageFrom,
  teamPageFrame,
  testGraphPool,
} from "@/hooks/environment/__tests__/graph-pool-pages";
import { CommGraphCloudSubscriptionManager } from "@/lib/comm-graph/comm-graph-cloud-subscription";
import { createCommGraphCloudSubscriptionOpener } from "@/lib/comm-graph/comm-graph-cloud-stream-opener";
import { cloudPagePorts } from "./cloud-page-ports";
import { GraphTestCalls, waitForGraphSignal } from "./graph-test-signals";
import { personComputer, relaysThrough } from "./listed-computers";

const TASK = "epic-1";
const TEAM = "team";
const RELAY = "relay";
const TEAM_ROW = armEvent("00000000-0000-7000-8000-000000000010", 10);

const managers: CommGraphCloudSubscriptionManager[] = [];
afterEach(() => {
  for (const manager of managers.splice(0)) manager.dispose();
});

function open(teamFails: boolean, withPerson: boolean) {
  const person = new FakeStreamClient(false);
  const team = new FakeStreamClient(false);
  const pages = new GraphTestCalls<Parameters<typeof graphPageFrom>[1]>();
  const teamPage = (request: Parameters<typeof graphPageFrom>[1]) => {
    pages.record(request);
    if (teamFails) throw new Error("The first team page failed");
    return graphPageFrom([TEAM_ROW], request);
  };
  const pool = resolveNamedHostClient(
    testGraphPool({ "environment.communicationGraph.readPage": teamPage }),
    POOL_HOST_ID,
  );
  if (pool === null) throw new Error("Expected the pool");
  const manager = new CommGraphCloudSubscriptionManager(
    TASK,
    cloudPagePorts(
      createCommGraphCloudSubscriptionOpener(() => ({
        close: () => undefined,
        wsStreamClient: person,
      })),
    ),
    () => undefined,
    0,
  );
  managers.push(manager);
  const claim = {};
  const bindTeam = (streams: FakeStreamClient): void => {
    manager.setCompositionSources(claim, {
      directory: {
        client: pool,
        streams,
        poolHostId: POOL_HOST_ID,
        viewerId: "user",
        environmentIds: [TEAM],
      },
      allowedEnvironmentIds: [TEAM],
      authorized: true,
      armsPending: false,
      armsDiscoveryFailed: false,
      unavailable: !withPerson,
    });
  };
  bindTeam(team);
  if (withPerson) {
    manager.reconcileRelays(relaysThrough([personComputer(RELAY)]));
    manager.attach();
  }
  return { manager, person, team, pages, bindTeam };
}

function catchUpPerson(session: FakeStreamClient["sessions"][number]): void {
  session.emit(
    {
      kind: "snapshot",
      epicId: TASK,
      hasBinaryPayload: false,
      events: [],
      headVersion: 0,
    },
    null,
  );
  session.emit(
    {
      kind: "caughtUp",
      epicId: TASK,
      hasBinaryPayload: false,
      cursor: null,
      headVersion: 0,
    },
    null,
  );
}

const transitions = [
  "hold and continue",
  "hold then rebuild",
  "terminal failure then retry",
  "replace the connection",
  "detach and attach",
] as const;

const transitionsByFeed = (["person", "team"] as const).flatMap((feed) =>
  [false, true].flatMap((initiallyCaughtUp) =>
    transitions
      .filter(
        (transition) => feed === "person" || transition !== "detach and attach",
      )
      .map((transition) => ({ feed, initiallyCaughtUp, transition })),
  ),
);

it.each(transitionsByFeed)(
  "$feed: $transition, already caught up: $initiallyCaughtUp",
  async ({ feed, initiallyCaughtUp, transition }) => {
    const view = open(false, true);
    const { manager } = view;
    const state = () => manager.getComposedGraph().state;
    await waitForGraphSignal(
      "the first graph picture to be ready",
      (listen) => manager.subscribe(listen),
      state,
      (status) => status === "ready",
    );
    const session = view[feed].sessions[0];
    const catchUp = (stream: typeof session) => {
      if (feed === "person") catchUpPerson(stream);
      else stream.emit(teamPageFrame(TASK, [], 10, true), null);
    };
    if (initiallyCaughtUp) catchUp(session);

    let replacement = session;
    switch (transition) {
      case "hold and continue":
        session.emitContinuityStatus("reconnecting", "held");
        expect(state()).toBe("ready");
        session.emitContinuityStatus("open", "continued");
        expect(state()).toBe("ready");
        if (feed === "person") {
          expect(manager.getSnapshot().initialHistoryCaughtUp).toBe(
            initiallyCaughtUp,
          );
        }
        expect(view[feed].sessions).toEqual([session]);
        return;
      case "hold then rebuild":
        session.emitContinuityStatus("reconnecting", "held");
        session.emitStatus("reconnecting");
        break;
      case "terminal failure then retry":
        session.emitFatalWithCode("CLIENT_CLOSED", "Stream ended");
        expect(state()).toBe("failed");
        catchUp(session);
        expect(state()).toBe("failed");
        manager.retry();
        replacement = view[feed].sessions[1];
        break;
      case "replace the connection":
        if (feed === "person") {
          manager.redialHosts([RELAY]);
          replacement = view.person.sessions[1];
        } else {
          const streams = new FakeStreamClient(false);
          view.bindTeam(streams);
          replacement = streams.sessions[0];
        }
        break;
      case "detach and attach":
        manager.detach();
        manager.attach();
        replacement = view.person.sessions[1];
        break;
    }

    expect(state()).toBe("loading");
    replacement.emitStatus("open");
    expect(state()).toBe("loading");
    catchUp(replacement);
    expect(state()).toBe("ready");
  },
);

it("offers retry for a failed first team page when no personal relay is available", async () => {
  const { manager, pages } = open(true, false);
  await waitForGraphSignal(
    "the first team page failure to reach the graph",
    (listen) => manager.subscribe(listen),
    () => {
      const { state, hasReadFailure } = manager.getComposedGraph();
      return { state, hasReadFailure };
    },
    ({ hasReadFailure }) => hasReadFailure,
  );
  expect(manager.getComposedGraph().state).toBe("failed");
  manager.retry();
  await pages.whenCount(2, "Try again to request a new team page");
  expect(pages.calls).toHaveLength(2);
});
