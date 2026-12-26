// @vitest-environment jsdom

import { focusManager } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import type { SystemResumeEvent } from "@traycer-clients/shared/platform/runner-host";
import {
  LINEAR_ADMIN_NEEDED,
  LINEAR_ASKED_MINE,
  LINEAR_CONNECTED,
  LINEAR_NO_TEAMS,
  LINEAR_REVOKED,
  type LinearState,
} from "@traycer/protocol/environment/__fixtures__/linear-service-fixture";
import {
  linearBot,
  prepareLinearPage,
  rowSays,
  type LinearPage,
} from "./environment-connectors-linear-support";
import { connectorNamed, rowButton } from "./connector-list-test-support";
import { connectedEvents } from "./environment-connectors-plain-row-fixtures";
import {
  settled,
  slackServiceRow,
} from "./environment-connectors-plain-row-support";
import {
  githubRow,
  EMPTY_ACTION_SNAPSHOT,
} from "./environment-connectors-support";
import { WAITING_ACCOUNT } from "./environment-connectors-github-test-support";

const CONNECTED_LINE = "Connected · Acme";
const NO_TEAMS_LINE = "Connected · Acme · No Linear teams yet";
const APPROVAL_LINE = "Needs approval again · Acme";
const POLL_MS = 5_000;

const WAITING = [
  {
    state: "an admin is needed",
    linear: LINEAR_ADMIN_NEEDED,
    line: "Needs a Linear admin · Acme",
  },
  {
    state: "a link was copied",
    linear: LINEAR_ASKED_MINE,
    line: "Waiting for a Linear admin · Acme",
  },
  {
    state: "no team can be read",
    linear: LINEAR_NO_TEAMS,
    line: NO_TEAMS_LINE,
  },
  {
    state: "it needs approval again",
    linear: LINEAR_REVOKED,
    line: APPROVAL_LINE,
  },
];

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** Linear with the app's stale time, so only a reread moves its row. */
function prepare(state: LinearState): LinearPage {
  const mounted = prepareLinearPage("team", {
    state,
    bots: [linearBot("reviewer", "Reviewer")],
    unnamed: { kind: "none", canChange: true },
  });
  const { queryClient } = mounted.harness;
  const defaults = queryClient.getDefaultOptions();
  queryClient.setDefaultOptions({
    ...defaults,
    queries: { ...defaults.queries, staleTime: 60_000 },
  });
  return mounted;
}

async function draw(state: LinearState, line: string): Promise<LinearPage> {
  const mounted = prepare(state);
  render(mounted.page, { wrapper: mounted.harness.Wrapper });
  await rowSays(line);
  await settled(mounted.harness);
  return mounted;
}

const servicesRoute = ({ environmentPath }: LinearPage): string =>
  `GET ${environmentPath}/connector-services`;

function serviceReads(mounted: LinearPage): number {
  return mounted.harness.cloudRequests.filter(
    ({ method, url }) =>
      `${method} ${new URL(url).pathname}` === servicesRoute(mounted),
  ).length;
}

/** What `during` adds to the reads of the services. */
async function readsFor(
  mounted: LinearPage,
  during: () => void | Promise<void>,
): Promise<number> {
  const before = serviceReads(mounted);
  // A reread that `during` starts is under way once this returns.
  await act(async () => {
    await during();
  });
  await settled(mounted.harness);
  return serviceReads(mounted) - before;
}

/** Holds the reads sent from now on until the promise is resolved. */
function holdReads(mounted: LinearPage): PromiseWithResolvers<void> {
  const { cloudResponses } = mounted.harness;
  const route = servicesRoute(mounted);
  const served = cloudResponses.get(route);
  if (served === undefined) throw new Error("The services are not served.");
  const reading = Promise.withResolvers<void>();
  cloudResponses.set(route, async (request) => {
    await reading.promise;
    return served(request);
  });
  return reading;
}

const comeBack = (): void => {
  window.dispatchEvent(new Event("focus"));
};

const wait = async (ms: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
};

describe("Linear's row when the window comes back", () => {
  it.each(WAITING)("turns where $state", async ({ linear, line }) => {
    const mounted = await draw(linear, line);
    mounted.world.state = LINEAR_CONNECTED;

    expect(await readsFor(mounted, comeBack)).toBe(1);

    await rowSays(CONNECTED_LINE);
  });

  it.each([
    {
      change: "Linear connects",
      state: LINEAR_CONNECTED,
      reads: 1,
      line: CONNECTED_LINE,
      service: null,
    },
    {
      change: "nothing changes",
      state: LINEAR_ADMIN_NEEDED,
      reads: 0,
      line: WAITING[0].line,
      service: null,
    },
    ...(["teams", "discord", "pagerduty", "slack"] as const).map((service) => ({
      change: `${service} connects`,
      state: LINEAR_ADMIN_NEEDED,
      reads: 1,
      line: WAITING[0].line,
      service,
    })),
  ])(
    "keeps tools current when GitHub starts the read and $change",
    async ({ state, reads, line, service }) => {
      const mounted = prepare(LINEAR_ADMIN_NEEDED);
      const { harness, world } = mounted;
      const github = githubRow([WAITING_ACCOUNT], true);
      world.beside = [github];
      if (service !== null) {
        world.beside = [
          github,
          service === "slack"
            ? slackServiceRow(null, false)
            : {
                catalogueId: service,
                tools: null,
                events: { status: "disconnected", installs: [] },
                actionSnapshot: EMPTY_ACTION_SNAPSHOT,
              },
        ];
      }
      render(mounted.page, { wrapper: harness.Wrapper });
      await rowSays(WAITING[0].line);
      await settled(harness);
      const serverReads = () =>
        harness.cloudRequests.filter(
          ({ method, url }) =>
            method === "GET" &&
            new URL(url).pathname === `${mounted.environmentPath}/mcp-servers`,
        ).length;
      const before = serverReads();
      const services = serviceReads(mounted);
      const held = holdReads(mounted);
      world.state = state;
      if (service !== null) {
        world.beside = [
          github,
          service === "slack"
            ? slackServiceRow(null, true)
            : {
                catalogueId: service,
                tools: null,
                ...connectedEvents(service),
              },
        ];
      }
      try {
        await act(async () => {
          focusManager.setFocused(false);
          focusManager.setFocused(true);
          await wait(0);
        });
        expect(serviceReads(mounted)).toBe(services + 1);
        await act(async () => {
          comeBack();
          held.resolve();
          await wait(0);
        });
        await settled(harness);
        await rowSays(line);
        await settled(harness);
        expect(serviceReads(mounted)).toBe(services + 1);
        expect(serverReads()).toBe(before + reads);
        if (state === LINEAR_CONNECTED) {
          fireEvent.keyDown(
            screen.getByRole("button", { name: "More for Linear" }),
            { key: "Enter" },
          );
          fireEvent.click(
            screen.getByRole("menuitem", { name: "Disconnect for Acme" }),
          );
          await screen.findByRole("dialog", {
            name: "Disconnect Linear for Acme?",
          });
        }
      } finally {
        held.resolve();
        focusManager.setFocused(undefined);
      }
    },
  );

  it("shows an approval that has ended since it was connected", async () => {
    const mounted = await draw(LINEAR_CONNECTED, CONNECTED_LINE);
    mounted.world.state = LINEAR_REVOKED;

    expect(await readsFor(mounted, comeBack)).toBe(1);

    await rowSays(APPROVAL_LINE);
  });

  it("turns when the phone's app returns to the front, not behind its lock screen", async () => {
    const mounted = prepare(LINEAR_CONNECTED);
    const resumed = vi.spyOn(mounted.harness.runnerHost, "onSystemResumed");
    render(mounted.page, { wrapper: mounted.harness.Wrapper });
    await rowSays(CONNECTED_LINE);
    await settled(mounted.harness);
    const event: SystemResumeEvent = {
      backgroundedForMs: null,
      screenLocked: true,
    };
    const resume = (screenLocked: boolean) => () => {
      for (const [handler] of resumed.mock.calls)
        handler({ ...event, screenLocked });
    };
    mounted.world.state = LINEAR_REVOKED;

    expect(await readsFor(mounted, resume(true))).toBe(0);
    expect(await readsFor(mounted, resume(false))).toBe(1);

    await rowSays(APPROVAL_LINE);
  });

  it("leaves a Connect view for Linear as it is", async () => {
    const mounted = prepare(LINEAR_ADMIN_NEEDED);
    render(mounted.visiting, { wrapper: mounted.harness.Wrapper });
    await screen.findByRole("button", { name: "Continue in browser" });
    await settled(mounted.harness);

    expect(await readsFor(mounted, comeBack)).toBe(0);
    expect(await readsFor(mounted, () => wait(3 * POLL_MS))).toBe(0);
  });
});

describe("Linear's row on a page left open", () => {
  it.each(WAITING)(
    "turns by itself where $state, and is read no more",
    async ({ linear, line }) => {
      const mounted = await draw(linear, line);
      mounted.world.state = LINEAR_CONNECTED;

      expect(await readsFor(mounted, () => wait(POLL_MS))).toBe(1);

      await rowSays(CONNECTED_LINE);
      expect(rowButton(connectorNamed("Linear"), "Open Linear")).toBe(
        undefined,
      );
      expect(await readsFor(mounted, () => wait(6 * POLL_MS))).toBe(0);
    },
  );

  it("isn't read while the app is in the background", async () => {
    const mounted = await draw(LINEAR_NO_TEAMS, NO_TEAMS_LINE);
    const visibility = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("hidden");
    expect(await readsFor(mounted, () => wait(3 * POLL_MS))).toBe(0);

    visibility.mockReturnValue("visible");
    expect(await readsFor(mounted, () => wait(POLL_MS))).toBe(1);
  });

  it("isn't read while a press on it is at work", async () => {
    const mounted = await draw(
      LINEAR_ASKED_MINE,
      "Waiting for a Linear admin · Acme",
    );
    const answer = Promise.withResolvers<EnvironmentTransportAnswer>();
    mounted.harness.cloudResponses.set(
      `DELETE ${mounted.environmentPath}/connectors/linear/admin-link`,
      () => answer.promise,
    );
    const cancel = rowButton(connectorNamed("Linear"), "Cancel");
    if (cancel === undefined) throw new Error("The row has no Cancel.");
    const before = serviceReads(mounted);
    fireEvent.click(cancel);

    await act(async () => {
      await wait(2 * POLL_MS);
      comeBack();
    });
    expect(serviceReads(mounted)).toBe(before);

    mounted.world.state = LINEAR_ADMIN_NEEDED;
    answer.resolve({
      status: 200,
      text: JSON.stringify({ status: "ended" }),
    });
    await rowSays("Needs a Linear admin · Acme");
  });

  it("keeps an open menu and the bots beside it while it is read", async () => {
    const mounted = await draw(LINEAR_NO_TEAMS, NO_TEAMS_LINE);
    const reading = holdReads(mounted);
    const bots = rowButton(connectorNamed("Linear"), "1 bot");
    if (bots === undefined) throw new Error("The row names no bot.");
    fireEvent.keyDown(screen.getByRole("button", { name: "More for Linear" }), {
      key: "Enter",
    });
    const item = screen.getByRole("menuitem", { name: "Tools" });
    const before = serviceReads(mounted);

    await act(() => wait(POLL_MS));
    expect(serviceReads(mounted)).toBe(before + 1);
    expect(bots.isConnected).toBe(true);

    await act(async () => {
      reading.resolve();
      await wait(0);
    });
    await settled(mounted.harness);
    expect(bots.isConnected).toBe(true);
    expect(item.isConnected).toBe(true);
  });

  it("leaves the Connect view in front of it ready while it is read", async () => {
    const mounted = await draw(LINEAR_ADMIN_NEEDED, WAITING[0].line);
    render(mounted.visiting, { wrapper: mounted.harness.Wrapper });
    const go = await screen.findByRole("button", {
      name: "Continue in browser",
    });
    await settled(mounted.harness);
    const reading = holdReads(mounted);
    const before = serviceReads(mounted);

    await act(() => wait(POLL_MS));
    expect(serviceReads(mounted)).toBe(before + 1);
    expect(go.matches(":disabled")).toBe(false);

    reading.resolve();
    await settled(mounted.harness);
    expect(go.matches(":disabled")).toBe(false);
  });

  it("gets a Connect view ready that opens while it is read", async () => {
    const mounted = await draw(LINEAR_ADMIN_NEEDED, WAITING[0].line);
    const reading = holdReads(mounted);
    const before = serviceReads(mounted);
    await act(() => wait(POLL_MS));
    expect(serviceReads(mounted)).toBe(before + 1);

    render(mounted.visiting, { wrapper: mounted.harness.Wrapper });
    reading.resolve();

    const go = await screen.findByRole("button", {
      name: "Continue in browser",
    });
    await vi.waitFor(() => expect(go.matches(":disabled")).toBe(false));
  });
});
