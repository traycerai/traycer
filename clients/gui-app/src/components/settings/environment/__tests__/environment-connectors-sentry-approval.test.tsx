import {
  authnWritesSince,
  openConnectorAuthorization,
} from "./environment-mcp-servers-test-support";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { queryOptions, useQuery } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  CONNECTOR_ACCESS_ENDED,
  SENTRY_APPROVAL_ENDED,
  type ConnectorApproval,
  type EnvironmentConnectorSummary,
  type SentryWaitingReason,
} from "@traycer/protocol/environment/connector-installs";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import { refreshConnectorReturns } from "@/components/settings/environment/connector-return-broker";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { connectorServicesViewerFilter } from "@/hooks/environment/use-connector-services";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import {
  WIRE_LAUNCH_NONCE,
  WIRE_PHASE_ID,
  connectorReturnSteps,
  mountConnectorReturns,
  wireEnvelope,
  wireRefusal,
} from "./connector-return-runtime-test-support";
import {
  choose,
  connectorNamed,
  expectTile,
  isTile,
  listedConnectors,
  menuOf,
  offeredBy,
  standingOf,
  waitForOffer,
} from "./connector-list-test-support";
import {
  BASE,
  EMPTY_ACTION_SNAPSHOT,
  SELECTED_TOOLS_SERVER_ID,
  withHeldConnectorNotifications,
} from "./environment-connectors-support";
import { pastedTokenServer } from "./environment-connectors-plain-row-fixtures";
import {
  NoBotUsageClient,
  OneBotUsageClient,
  SENTRY_ACTION_SNAPSHOT,
  SERVICES_READ,
  catalogueEntryById,
  disconnectRoute,
  holdNext,
  mountEnvPage,
  mountServiceRows,
  press,
  sentryServiceRow,
  serverDeclaration,
  settled,
  slackServiceRow,
  type HeldAnswer,
} from "./environment-connectors-plain-row-support";
import {
  TEAM_TEST_VIEWER,
  recordAppLoggerCalls,
  type TeamPageHarness,
} from "./team-configuration-test-support";

const OLD_LINK = `https://platform.example.test/sentry/approve/${"a".repeat(43)}`;
const NEW_LINK = `https://platform.example.test/sentry/approve/${"b".repeat(43)}`;
const RENEW_ROUTE = `POST ${BASE}/connector-installs/sentry/request/renew`;
const CANCEL_ROUTE = `POST ${BASE}/connector-installs/sentry/request/cancel`;
const WAITING = "Waiting for a Sentry admin · Acme";
const LINK_ENDED = "The link has ended · Acme";
const APPROVED = "A Sentry admin approved Acme";
const APPROVAL_ENDED = "Sentry approval ended";

function approval(url: string | null, yours: boolean): ConnectorApproval {
  return {
    url,
    endsAt: new Date(Date.now() + 60_000).toISOString(),
    yours,
  };
}

function waiting(
  statusReason: SentryWaitingReason,
  sent: ConnectorApproval | null,
): EnvironmentConnectorSummary {
  return sentryServiceRow({
    status: "awaiting_approval",
    statusReason,
    approval: sent,
    tools: null,
  });
}

const accessEnded = sentryServiceRow({
  status: "disconnected",
  statusReason: CONNECTOR_ACCESS_ENDED,
  approval: null,
  tools: null,
});

/** Sentry as a person finds it before anyone connected it. */
const notConnected: EnvironmentConnectorSummary = {
  ...accessEnded,
  events: { status: "disconnected", installs: [] },
  actionSnapshot: EMPTY_ACTION_SNAPSHOT,
};

const approvalEnded = sentryServiceRow({
  status: "connected",
  statusReason: SENTRY_APPROVAL_ENDED,
  approval: null,
  tools: null,
});

const connected = sentryServiceRow({
  status: "connected",
  statusReason: null,
  approval: null,
  tools: null,
});

/** The states in which Sentry's connection needs a repair. */
const NEEDS_REPAIR = [
  { state: "access ended", line: "Not connected", row: () => accessEnded },
  {
    state: "waiting for an admin",
    line: WAITING,
    row: () => waiting("sentry_admin_requested", approval(OLD_LINK, true)),
  },
  {
    state: "approval ended",
    line: "Connected · Acme",
    row: () => approvalEnded,
  },
];

/** Sentry's row beside whatever `others` lists; `change` is what the next read answers. */
function mountSentry(
  role: "editor" | "viewer",
  first: EnvironmentConnectorSummary,
  others: readonly EnvironmentConnectorSummary[],
) {
  let sentry = first;
  const harness = mountServiceRows(role, () => [...others, sentry]);
  return {
    harness,
    change: (next: EnvironmentConnectorSummary) => {
      sentry = next;
    },
  };
}

function renderPage(harness: TeamPageHarness): void {
  render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
}

const botReadCount = { value: 0 };

const botReadOptions = queryOptions({
  queryKey: ["bot-connector-settings", "bot-1"],
  queryFn: () => {
    botReadCount.value += 1;
    return Promise.resolve(botReadCount.value);
  },
});

function BotReadsProbe(): null {
  useQuery(botReadOptions);
  return null;
}

function mountBotReads(): {
  readonly Probe: () => null;
  readonly reads: () => number;
} {
  botReadCount.value = 0;
  return { Probe: BotReadsProbe, reads: () => botReadCount.value };
}

/** The page where the bots of a connector can be opened, which needs a router. */
async function renderPageWithBots(
  harness: TeamPageHarness,
  client: OneBotUsageClient,
): Promise<void> {
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <harness.Wrapper>
          <BotConnectorSettingsClientContext value={client}>
            <EnvironmentMcpServersPage />
          </BotConnectorSettingsClientContext>
        </harness.Wrapper>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  render(<RouterProvider router={router} />);
}

/** Sentry's row once the list says `line` of it. */
async function sentryRow(line: string): Promise<HTMLElement> {
  return waitFor(() => {
    const row = connectorNamed("Sentry");
    expect(standingOf(row)).toBe(line);
    return row;
  });
}

function jsonAnswer(status: number, body: unknown): EnvironmentTransportAnswer {
  return { status, text: JSON.stringify(body) };
}

function requestsOf(harness: TeamPageHarness, route: string): number {
  return harness.cloudRequests.filter(
    (request) => `${request.method} ${new URL(request.url).pathname}` === route,
  ).length;
}

describe("Sentry's row while its admin has to approve", () => {
  it("copies the message with the link, and Cancel withdraws the request without disconnecting or opening Sentry", async () => {
    const { harness, change } = mountSentry(
      "editor",
      waiting("sentry_admin_requested", approval(OLD_LINK, true)),
      [],
    );
    const botSettings = mountBotReads();
    harness.cloudResponses.set(CANCEL_ROUTE, () => {
      change(notConnected);
      return jsonAnswer(200, {});
    });
    harness.cloudResponses.set(disconnectRoute("sentry"), () =>
      jsonAnswer(200, {
        status: "disconnected",
        sentryUninstallUrl: "https://sentry.io/settings/acme/sentry-apps/",
      }),
    );
    userEvent.setup();
    render(
      <>
        <botSettings.Probe />
        <EnvironmentMcpServersPage />
      </>,
      { wrapper: harness.Wrapper },
    );
    const row = await sentryRow(WAITING);
    expect(offeredBy(row)).toEqual(["Copy message", "Cancel"]);
    const botReadsBefore = botSettings.reads();

    choose(row, "Copy message");
    await within(row).findByRole("button", { name: "Copied" });
    expect(await navigator.clipboard.readText()).toContain(OLD_LINK);

    const before = harness.cloudRequests.length;
    choose(row, "Cancel");
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitForOffer(() => expectTile("Sentry"));
    await settled(harness);
    expect(authnWritesSince(harness, before)).toEqual([
      {
        method: "POST",
        path: `${BASE}/connector-installs/sentry/request/cancel`,
        body: {},
      },
    ]);
    expect(openConnectorAuthorization).not.toHaveBeenCalled();
    expect(botSettings.reads()).toBe(botReadsBefore + 1);
  });

  it("keeps connected pasted-token tools when Cancel withdraws the request", async () => {
    const sentry = catalogueEntryById("sentry");
    const declaration = serverDeclaration(
      SELECTED_TOOLS_SERVER_ID,
      "sentry",
      sentry.url,
      { key: "sentry", revision: 1, toolToggles: {}, offFor: [] },
    );
    const toolsSnapshot = {
      serverId: SELECTED_TOOLS_SERVER_ID,
      updatedAt: "2026-12-12T08:30:00.000Z",
    };
    let cancelled = false;
    const harness = mountEnvPage({
      servers: () => [declaration],
      hostServers: [],
      revision: () => "1",
      mcpServers: () => ({ servers: [pastedTokenServer(declaration)] }),
      services: () => ({
        connectors: [
          {
            ...(cancelled
              ? notConnected
              : waiting("sentry_admin_requested", approval(OLD_LINK, true))),
            tools: { status: "connected", serverId: SELECTED_TOOLS_SERVER_ID },
            actionSnapshot: {
              tools: toolsSnapshot,
              install: cancelled ? null : SENTRY_ACTION_SNAPSHOT.install,
            },
          },
        ],
      }),
    });
    harness.cloudResponses.set(CANCEL_ROUTE, () => {
      cancelled = true;
      return { status: 204, text: "" };
    });
    harness.cloudResponses.set(disconnectRoute("sentry"), () =>
      jsonAnswer(200, { status: "disconnected" }),
    );
    renderPage(harness);
    const row = await sentryRow(WAITING);
    expect(offeredBy(row)).toEqual(["Copy message", "Cancel"]);

    const before = harness.cloudRequests.length;
    choose(row, "Cancel");

    const settledRow = await sentryRow("Setup not finished");
    await settled(harness);
    expect(isTile(settledRow)).toBe(false);
    expect(offeredBy(settledRow)).toEqual([
      "Reconnect",
      "Tools",
      "Disconnect for Acme",
    ]);
    expect(authnWritesSince(harness, before)).toEqual([
      {
        method: "POST",
        path: `${BASE}/connector-installs/sentry/request/cancel`,
        body: {},
      },
    ]);
    expect(
      harness.paramsOf("environment.configuration.mcpServers.delete"),
    ).toEqual([]);
    expect(harness.paramsOf("environment.configuration.items.delete")).toEqual(
      [],
    );
    expect(openConnectorAuthorization).not.toHaveBeenCalled();
  });

  it("sends one cancel request for two quick Cancel presses and holds the row until the list settles", async () => {
    const { harness, change } = mountSentry(
      "editor",
      waiting("sentry_admin_requested", approval(OLD_LINK, true)),
      [],
    );
    harness.cloudResponses.set(CANCEL_ROUTE, () => {
      change(notConnected);
      return jsonAnswer(200, {});
    });
    renderPage(harness);
    const row = await sentryRow(WAITING);
    await settled(harness);
    const heldCancel = holdNext(harness, CANCEL_ROUTE);
    const button = within(row).getByRole("button", { name: "Cancel" });

    await withHeldConnectorNotifications(async () => {
      act(() => {
        fireEvent.click(button);
        fireEvent.click(button);
      });
      await heldCancel.asked();
    });
    await waitFor(() => expect(button).toHaveProperty("disabled", true));
    expect(within(button).getByTestId("muted-agent-spinner")).toBeTruthy();

    const heldRead = holdNext(harness, SERVICES_READ);
    heldCancel.release(null);
    await heldRead.asked();
    expect(button).toHaveProperty("disabled", true);
    expect(isTile(connectorNamed("Sentry"))).toBe(false);

    heldRead.release(null);
    await waitForOffer(() => expectTile("Sentry"));
    await settled(harness);
    expect(requestsOf(harness, CANCEL_ROUTE)).toBe(1);
    expect(requestsOf(harness, disconnectRoute("sentry"))).toBe(0);
  });

  it.each([
    { label: "refused", status: 409 },
    { label: "missing on an older server", status: 404 },
  ] as const)(
    "keeps the waiting row and shows the failure without disconnecting when Cancel is $label ($status)",
    async ({ status }) => {
      const { harness, change } = mountSentry(
        "editor",
        waiting("sentry_admin_requested", approval(OLD_LINK, true)),
        [],
      );
      const botSettings = mountBotReads();
      harness.cloudResponses.set(CANCEL_ROUTE, () => jsonAnswer(status, {}));
      harness.cloudResponses.set(disconnectRoute("sentry"), () => {
        change(notConnected);
        return jsonAnswer(200, { status: "disconnected" });
      });
      render(
        <>
          <botSettings.Probe />
          <EnvironmentMcpServersPage />
        </>,
        { wrapper: harness.Wrapper },
      );

      await sentryRow(WAITING);
      await settled(harness);
      const botReadsBefore = botSettings.reads();
      const before = harness.cloudRequests.length;
      choose(connectorNamed("Sentry"), "Cancel");

      expect(
        await screen.findByText("Couldn't cancel. Try again."),
      ).toBeTruthy();
      await settled(harness);
      expect(standingOf(connectorNamed("Sentry"))).toBe(WAITING);
      expect(offeredBy(connectorNamed("Sentry"))).toEqual([
        "Copy message",
        "Cancel",
      ]);
      expect(authnWritesSince(harness, before)).toEqual([
        {
          method: "POST",
          path: `${BASE}/connector-installs/sentry/request/cancel`,
          body: {},
        },
      ]);
      expect(openConnectorAuthorization).not.toHaveBeenCalled();
      expect(botSettings.reads()).toBe(botReadsBefore);
    },
  );

  it.each([
    { who: "a teammate of the person who asked", role: "editor" as const },
    { who: "a viewer", role: "viewer" as const },
  ])("offers $who no message", async ({ role }) => {
    const { harness } = mountSentry(
      role,
      waiting(
        "sentry_admin_requested",
        role === "viewer" ? null : approval(OLD_LINK, false),
      ),
      [],
    );
    renderPage(harness);

    const row = await sentryRow(WAITING);
    await settled(harness);
    expect(offeredBy(row)).toEqual(role === "viewer" ? [] : ["Cancel"]);
  });

  it("says the link has ended once its time passes, without another read", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { harness } = mountSentry(
      "editor",
      waiting("sentry_admin_requested", approval(OLD_LINK, true)),
      [],
    );
    renderPage(harness);
    await sentryRow(WAITING);
    await settled(harness);
    const reads = requestsOf(harness, SERVICES_READ);

    await act(() => vi.advanceTimersByTimeAsync(61_000));

    const row = await sentryRow(LINK_ENDED);
    expect(offeredBy(row)).toEqual(["Copy new message", "Cancel"]);
    expect(requestsOf(harness, SERVICES_READ)).toBe(reads);
  });

  it("asks for one new link for two quick presses, copies it and waits again", async () => {
    const { harness, change } = mountSentry(
      "editor",
      waiting("sentry_admin_link_ended", approval(null, true)),
      [],
    );
    harness.cloudResponses.set(RENEW_ROUTE, () => {
      const renewed = approval(NEW_LINK, true);
      change(waiting("sentry_admin_requested", renewed));
      return jsonAnswer(200, { approval: renewed });
    });
    userEvent.setup();
    renderPage(harness);
    const row = await sentryRow(LINK_ENDED);
    const held = holdNext(harness, RENEW_ROUTE);
    const button = within(row).getByRole("button", {
      name: "Copy new message",
    });

    fireEvent.click(button);
    fireEvent.click(button);
    await held.asked();
    held.release(null);

    await sentryRow(WAITING);
    await settled(harness);
    await waitFor(async () =>
      expect(await navigator.clipboard.readText()).toContain(NEW_LINK),
    );
    expect(requestsOf(harness, RENEW_ROUTE)).toBe(1);
  });

  it("shows a refused new link as a line, and neither logs nor shows a link", async () => {
    const logged = recordAppLoggerCalls();
    const { harness } = mountSentry(
      "editor",
      waiting("sentry_admin_link_ended", approval(null, true)),
      [],
    );
    harness.cloudResponses.set(RENEW_ROUTE, () =>
      jsonAnswer(409, { approval: approval(NEW_LINK, true), url: OLD_LINK }),
    );
    userEvent.setup();
    renderPage(harness);
    await navigator.clipboard.writeText("untouched");

    choose(await sentryRow(LINK_ENDED), "Copy new message");

    expect(
      await screen.findByText("Couldn't make a new link. Try again."),
    ).toBeTruthy();
    await settled(harness);
    for (const link of [OLD_LINK, NEW_LINK]) {
      expect(logged()).not.toContain(link);
      expect(document.body.textContent).not.toContain(link);
    }
    expect(await navigator.clipboard.readText()).toBe("untouched");
  });

  it("starts Sentry straight from Connect once approved, though its tools are not signed in", async () => {
    const { harness } = mountSentry(
      "editor",
      sentryServiceRow({
        status: "awaiting_approval",
        statusReason: "sentry_admin_approved",
        approval: { url: null, endsAt: null, yours: true },
        tools: "disconnected",
      }),
      [],
    );
    const { wire, runtime } = await mountConnectorReturns(harness, {});
    renderPage(harness);
    const row = await sentryRow(APPROVED);
    const before = harness.cloudRequests.length;

    choose(row, "Connect");

    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    expect(connectorReturnSteps(harness, before)).toContain(
      "POST sentry/start",
    );
    expect(wire.starts().map((call) => call.provider)).toEqual(["sentry"]);
  });

  it("offers no Connect on a teammate's approved request", async () => {
    const { harness } = mountSentry(
      "editor",
      waiting("sentry_admin_approved", {
        url: null,
        endsAt: null,
        yours: false,
      }),
      [],
    );
    renderPage(harness);

    const row = await sentryRow(APPROVED);
    await settled(harness);
    expect(offeredBy(row)).toEqual(["Cancel"]);
  });

  it("keeps its row while the list is read again after a start that waits for an admin", async () => {
    const { harness, change } = mountSentry("editor", notConnected, []);
    const reread = Promise.withResolvers<HeldAnswer>();
    await mountConnectorReturns(harness, {
      start: (call) => {
        change(waiting("sentry_admin_requested", approval(OLD_LINK, true)));
        reread.resolve(holdNext(harness, SERVICES_READ));
        return wireEnvelope(call, { kind: "awaiting_approval" }, WIRE_PHASE_ID);
      },
    });
    renderPage(harness);

    await press("Sentry", "Connect");
    const held = await reread.promise;
    await held.asked();
    expect(isTile(connectorNamed("Sentry"))).toBe(false);

    held.release(null);
    await sentryRow(WAITING);
  });
});

/** Count connector list reads still in flight. */
function listReads({ queryClient }: TeamPageHarness): number {
  return queryClient.isFetching(
    connectorServicesViewerFilter(TEAM_TEST_VIEWER),
  );
}

describe("Sentry's row while the person is away", () => {
  it.each(["sentry_admin_requested", "sentry_admin_link_ended"] as const)(
    "reads the list again on a return to the window and offers Connect once approved (%s)",
    async (reason) => {
      const { harness, change } = mountSentry(
        "editor",
        waiting(
          reason,
          approval(reason === "sentry_admin_requested" ? OLD_LINK : null, true),
        ),
        [],
      );
      renderPage(harness);
      await sentryRow(
        reason === "sentry_admin_requested" ? WAITING : LINK_ENDED,
      );
      await settled(harness);
      change(
        waiting("sentry_admin_approved", {
          url: null,
          endsAt: null,
          yours: true,
        }),
      );

      fireEvent.focus(window);

      const row = await sentryRow(APPROVED);
      await waitForOffer(() => expect(offeredBy(row)).toContain("Connect"));
    },
  );

  it("offers Connect once approved though two other sign-ins are open", async () => {
    // The app checks its open sign-ins on a return before the page hears of it.
    window.addEventListener("focus", refreshConnectorReturns);
    try {
      const { harness, change } = mountSentry(
        "editor",
        waiting("sentry_admin_requested", approval(OLD_LINK, true)),
        [
          slackServiceRow(null, false),
          {
            ...slackServiceRow(null, false),
            catalogueId: "linear",
            tools: null,
          },
        ],
      );
      const { runtime, wire } = await mountConnectorReturns(harness, {});
      renderPage(harness);
      await sentryRow(WAITING);
      await press("Slack", "Connect");
      await waitFor(() => expect(runtime.opened).toHaveLength(1));
      await press("Linear", "Connect");
      await waitFor(() => expect(runtime.opened).toHaveLength(2));
      await settled(harness);
      const held = holdNext(
        harness,
        `POST ${BASE}/connector-returns/${wire.starts()[1]?.attemptId}/status`,
      );
      change(
        waiting("sentry_admin_approved", {
          url: null,
          endsAt: null,
          yours: true,
        }),
      );

      fireEvent.focus(window);
      await held.asked();
      await waitFor(() => expect(harness.queryClient.isMutating()).toBe(1));
      held.release(null);

      const row = await sentryRow(APPROVED);
      await waitForOffer(() => expect(offeredBy(row)).toContain("Connect"));
    } finally {
      window.removeEventListener("focus", refreshConnectorReturns);
    }
  });

  it.each([
    { action: "Copy message", route: RENEW_ROUTE },
    { action: "Cancel", route: CANCEL_ROUTE },
  ])(
    "reads the list only once a press on $action is over",
    async ({ action, route }) => {
      const start = Date.now();
      vi.useFakeTimers({ now: start, toFake: ["Date"] });
      const { harness, change } = mountSentry(
        "editor",
        waiting("sentry_admin_requested", approval(OLD_LINK, true)),
        [],
      );
      harness.cloudResponses.set(route, () => jsonAnswer(409, {}));
      renderPage(harness);
      const row = await sentryRow(WAITING);
      await settled(harness);
      const held = holdNext(harness, route);
      // The old link has ended, so its message asks for a new one.
      vi.setSystemTime(start + 120_000);
      choose(row, action);
      await held.asked();

      fireEvent.focus(window);

      expect(listReads(harness)).toBe(0);
      change(
        waiting("sentry_admin_approved", {
          url: null,
          endsAt: null,
          yours: true,
        }),
      );
      held.release(null);
      await sentryRow(APPROVED);
    },
  );

  it("reads the list again when the computer wakes, unless its screen is locked", async () => {
    const { harness } = mountSentry(
      "editor",
      waiting("sentry_admin_requested", approval(OLD_LINK, true)),
      [],
    );
    const onSystemResumed = vi.spyOn(harness.runnerHost, "onSystemResumed");
    renderPage(harness);
    await sentryRow(WAITING);
    await settled(harness);
    const resume = (screenLocked: boolean) => {
      for (const [handler] of onSystemResumed.mock.calls)
        handler({ backgroundedForMs: null, screenLocked });
    };
    const reads = requestsOf(harness, SERVICES_READ);

    resume(true);
    expect(listReads(harness)).toBe(0);
    resume(false);

    expect(listReads(harness)).toBe(1);
    await settled(harness);
    expect(requestsOf(harness, SERVICES_READ)).toBe(reads + 1);
  });

  it("asks for a new link, and copies only it, when the old one ended while the computer slept", async () => {
    const start = Date.now();
    vi.useFakeTimers({ now: start, toFake: ["Date"] });
    const { harness, change } = mountSentry(
      "editor",
      waiting("sentry_admin_requested", approval(OLD_LINK, true)),
      [],
    );
    harness.cloudResponses.set(RENEW_ROUTE, () => {
      const renewed = approval(NEW_LINK, true);
      change(waiting("sentry_admin_requested", renewed));
      return jsonAnswer(200, { approval: renewed });
    });
    userEvent.setup();
    renderPage(harness);
    const row = await sentryRow(WAITING);
    await settled(harness);
    await navigator.clipboard.writeText("untouched");
    const held = holdNext(harness, RENEW_ROUTE);
    // Past the end, with the row's own timer not yet fired.
    vi.setSystemTime(start + 120_000);
    expect(offeredBy(row)).toEqual(["Copy message", "Cancel"]);

    choose(row, "Copy message");
    await held.asked();
    expect(await navigator.clipboard.readText()).toBe("untouched");
    held.release(null);

    await sentryRow(WAITING);
    await settled(harness);
    await waitFor(async () =>
      expect(await navigator.clipboard.readText()).toContain(NEW_LINK),
    );
    expect(await navigator.clipboard.readText()).not.toContain(OLD_LINK);
    expect(requestsOf(harness, RENEW_ROUTE)).toBe(1);
  });
});

describe("Sentry's row once Sentry ended the connection or its approval", () => {
  it("says Not connected, keeps its bots, and reconnects", async () => {
    const { harness } = mountSentry("editor", accessEnded, []);
    const { wire } = await mountConnectorReturns(harness, {});
    await renderPageWithBots(harness, new OneBotUsageClient("sentry"));
    const row = await sentryRow("Not connected");

    fireEvent.click(await within(row).findByRole("button", { name: "1 bot" }));
    expect(within(row).getByText("sentry bot")).toBeTruthy();
    expect(isTile(row)).toBe(false);
    expect(menuOf(row)).toContain("Disconnect for Acme");

    choose(row, "Reconnect");
    await waitFor(() =>
      expect(wire.starts().map((call) => call.provider)).toEqual(["sentry"]),
    );
  });

  it("gives Sentry's attempt the bots button and Slack's none", async () => {
    const { harness } = mountSentry("editor", accessEnded, [
      slackServiceRow(null, true),
    ]);
    await mountConnectorReturns(harness, {});
    await renderPageWithBots(harness, new OneBotUsageClient("slack", "sentry"));
    await within(await sentryRow("Not connected")).findByRole("button", {
      name: "1 bot",
    });

    await press("Slack", "Reconnect");
    await press("Sentry", "Reconnect");

    await waitForOffer(() => {
      for (const name of ["Slack", "Sentry"])
        expect(standingOf(connectorNamed(name))).toBe(
          "Finish connecting in your browser",
        );
    });
    expect(
      await within(connectorNamed("Sentry")).findByRole("button", {
        name: "1 bot",
      }),
    ).toBeTruthy();
    await settled(harness);
    expect(
      within(connectorNamed("Slack")).queryByRole("button", { name: "1 bot" }),
    ).toBeNull();
  });

  it("lists the bot without offering to add one while it connects again", async () => {
    const { harness } = mountSentry("editor", accessEnded, []);
    await mountConnectorReturns(harness, {});
    await renderPageWithBots(harness, new OneBotUsageClient("sentry"));
    await sentryRow("Not connected");

    await press("Sentry", "Reconnect");
    const row = await sentryRow("Finish connecting in your browser");
    fireEvent.click(await within(row).findByRole("button", { name: "1 bot" }));

    expect(within(row).getByText("sentry bot")).toBeTruthy();
    expect(addToBot(row)).toBeNull();
  });

  it("offers file access while the organization stays connected", async () => {
    const { harness } = mountSentry(
      "editor",
      sentryServiceRow({
        status: "connected",
        statusReason: "sentry_attachment_approval",
        approval: null,
        tools: null,
      }),
      [
        { ...slackServiceRow(null, true), tools: null },
        { ...slackServiceRow(null, true), catalogueId: "linear", tools: null },
      ],
    );
    const { wire } = await mountConnectorReturns(harness, {});
    renderPage(harness);
    const row = await sentryRow("Connected · Acme");
    expect(listedConnectors().rows).toEqual(["Linear", "Slack", "Sentry"]);
    expect(
      within(row).getByText(
        "Reconnect to let bots open files attached to events and feedback.",
      ),
    ).toBeTruthy();
    await press("Sentry", "Reconnect");
    await waitFor(() =>
      expect(wire.starts().map((call) => call.provider)).toEqual(["sentry"]),
    );
    expect(requestsOf(harness, disconnectRoute("sentry"))).toBe(0);
  });
  it("stays connected when only the approval ended, and reconnects without asking to disconnect", async () => {
    const { harness } = mountSentry("editor", approvalEnded, []);
    const { wire } = await mountConnectorReturns(harness, {});
    renderPage(harness);
    const row = await sentryRow("Connected · Acme");
    expect(within(row).getByText(APPROVAL_ENDED)).toBeTruthy();
    const before = harness.cloudRequests.length;

    await press("Sentry", "Reconnect");

    await waitFor(() =>
      expect(wire.starts().map((call) => call.provider)).toEqual(["sentry"]),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(requestsOf(harness, disconnectRoute("sentry"))).toBe(0);
    expect(connectorReturnSteps(harness, before)).toContain(
      "POST sentry/start",
    );
  });

  it("shows a viewer both lines and no button", async () => {
    const { harness } = mountSentry("viewer", approvalEnded, []);
    renderPage(harness);

    const row = await sentryRow("Connected · Acme");
    await settled(harness);
    expect(within(row).getByText(APPROVAL_ENDED)).toBeTruthy();
    expect(offeredBy(row)).toEqual([]);
  });

  it("shows a refused Reconnect, and Dismiss brings the connected row back", async () => {
    const { harness } = mountSentry("editor", approvalEnded, []);
    await mountConnectorReturns(harness, {
      prepare: () => wireRefusal(409, "connector_access_denied", null),
    });
    renderPage(harness);
    await sentryRow("Connected · Acme");

    await press("Sentry", "Reconnect");
    await waitForOffer(() =>
      expect(offeredBy(connectorNamed("Sentry"))).toContain("Dismiss"),
    );
    choose(connectorNamed("Sentry"), "Dismiss");

    const row = await sentryRow("Connected · Acme");
    expect(within(row).getByText(APPROVAL_ENDED)).toBeTruthy();
    expect(offeredBy(row)).toContain("Reconnect");
  });
});

/** An editor's Sentry row, once the page has its answer about the bots. */
async function rowWithUsageRead(
  summary: EnvironmentConnectorSummary,
  line: string,
  client: OneBotUsageClient,
): Promise<HTMLElement> {
  const { harness } = mountSentry("editor", summary, []);
  const send = vi.spyOn(client, "send");
  await renderPageWithBots(harness, client);
  await sentryRow(line);
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ op: "usage.list", part: "others" }),
      expect.anything(),
    ),
  );
  await settled(harness);
  return sentryRow(line);
}

function addToBot(row: HTMLElement): HTMLElement | null {
  return within(row).queryByRole("button", { name: "Add a bot" });
}

describe("Adding Sentry to a bot from its row", () => {
  it("offers it on a connected row that no bot uses", async () => {
    const row = await rowWithUsageRead(
      connected,
      "Connected · Acme",
      new NoBotUsageClient("sentry"),
    );

    const count = within(row).getByRole("button", { name: "0 bots" });
    fireEvent.click(count);
    expect(within(row).getByText("No bots yet")).toBeTruthy();
    expect(addToBot(row)).not.toBeNull();
  });

  it.each(NEEDS_REPAIR)(
    "does not offer it where no bot uses the row and it needs a repair: $state",
    async ({ line, row: summary }) => {
      const row = await rowWithUsageRead(
        summary(),
        line,
        new NoBotUsageClient("sentry"),
      );

      expect(addToBot(row)).toBeNull();
      expect(within(row).queryByText("0 bots")).toBeNull();
      expect(within(row).queryByText("Bot count unavailable")).toBeNull();
    },
  );

  it("offers it at the end of a connected row's bot list", async () => {
    const row = await rowWithUsageRead(
      connected,
      "Connected · Acme",
      new OneBotUsageClient("sentry"),
    );

    fireEvent.click(within(row).getByRole("button", { name: "1 bot" }));

    expect(within(row).getByText("sentry bot")).toBeTruthy();
    expect(addToBot(row)).not.toBeNull();
  });

  it.each(NEEDS_REPAIR)(
    "lists the bot without offering it where the row needs a repair: $state",
    async ({ line, row: summary }) => {
      const row = await rowWithUsageRead(
        summary(),
        line,
        new OneBotUsageClient("sentry"),
      );

      fireEvent.click(within(row).getByRole("button", { name: "1 bot" }));

      expect(within(row).getByText("sentry bot")).toBeTruthy();
      expect(addToBot(row)).toBeNull();
    },
  );
});
