import { authnWritesSince } from "./environment-mcp-servers-test-support";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  CONNECTOR_ACCESS_ENDED,
  type EnvironmentConnectorSummary,
} from "@traycer/protocol/environment/connector-installs";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import {
  mountConnectorReturns,
  wireRefusal,
} from "./connector-return-runtime-test-support";
import {
  connectorNamed,
  choose,
  listedConnectors,
  menuOf,
  offeredBy,
  standingOf,
  waitForOffer,
} from "./connector-list-test-support";
import {
  BASE,
  SELECTED_TOOLS_SERVER_ID,
  confirmDisconnect,
  withHeldConnectorNotifications,
} from "./environment-connectors-support";
import { disconnectedService } from "./environment-connectors-plain-row-fixtures";
import {
  NoBotUsageClient,
  OneBotUsageClient,
  SENTRY_ACTION_SNAPSHOT,
  SERVICES_READ,
  catalogueEntryById,
  connectedOAuthAuthnServer,
  disconnectRoute,
  holdNext,
  mountEnvPage,
  mountServiceRows,
  pagerDutyServiceRow,
  press,
  rereadServices,
  sentryServiceRow,
  serverDeclaration,
  settled,
  slackServiceRow,
} from "./environment-connectors-plain-row-support";
import type { TeamPageHarness } from "./team-configuration-test-support";

const SWITCH_ON_PATH = `${BASE}/connector-services/pagerduty/webhook/switch-on`;
const SWITCH_ON_ROUTE = `POST ${SWITCH_ON_PATH}`;
const MEMBERS_ROUTE = `GET ${BASE}/members`;
const SWITCH_ON = "Switch on PagerDuty";
const CONNECTED = "Connected · acme";
const SWITCHED_OFF = "Webhook switched off in PagerDuty";

function connectedRow(
  statusReason: string | null,
): EnvironmentConnectorSummary {
  return pagerDutyServiceRow({
    status: "connected",
    statusReason,
    tools: null,
  });
}

const accessEnded = pagerDutyServiceRow({
  status: "disconnected",
  statusReason: CONNECTOR_ACCESS_ENDED,
  tools: null,
});

/** PagerDuty's row; `change` is what the next read answers. */
function mountPagerDuty(
  role: "editor" | "viewer",
  first: EnvironmentConnectorSummary,
) {
  let pagerDuty = first;
  const harness = mountServiceRows(role, () => [pagerDuty]);
  return {
    harness,
    change: (next: EnvironmentConnectorSummary) => {
      pagerDuty = next;
    },
  };
}

function renderPage(harness: TeamPageHarness): void {
  render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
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

/** PagerDuty's row once the list says `line` of it. */
async function pagerDutyRow(line: string): Promise<HTMLElement> {
  return waitFor(() => {
    const row = connectorNamed("PagerDuty");
    expect(standingOf(row)).toBe(line);
    return row;
  });
}

/** PagerDuty's row, once the page has its answer about the bots. */
async function rowWithUsageRead(
  harness: TeamPageHarness,
  line: string,
  client: OneBotUsageClient,
): Promise<HTMLElement> {
  const send = vi.spyOn(client, "send");
  await renderPageWithBots(harness, client);
  await pagerDutyRow(line);
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ op: "usage.list" }),
      expect.anything(),
    ),
  );
  await settled(harness);
  return pagerDutyRow(line);
}

function addToBot(row: HTMLElement): HTMLElement | null {
  return within(row).queryByRole("button", { name: "Add to a bot" });
}

function jsonAnswer(status: number, body: unknown): EnvironmentTransportAnswer {
  return { status, text: JSON.stringify(body) };
}

function requestsOf(harness: TeamPageHarness, route: string): number {
  return harness.cloudRequests.filter(
    (request) => `${request.method} ${new URL(request.url).pathname}` === route,
  ).length;
}

describe("PagerDuty's row while its webhook sends nothing", () => {
  it.each([
    { statusReason: "webhook_off", line: SWITCHED_OFF },
    {
      statusReason: "webhook_deleted",
      line: "Webhook deleted in PagerDuty",
    },
  ])(
    "says so and offers Switch on in place of a new bot ($statusReason)",
    async ({ statusReason, line }) => {
      const { harness } = mountPagerDuty("editor", connectedRow(statusReason));
      const row = await rowWithUsageRead(
        harness,
        line,
        new OneBotUsageClient("pagerduty"),
      );

      expect(offeredBy(row)).toEqual([SWITCH_ON, "Disconnect"]);
      fireEvent.click(within(row).getByRole("button", { name: "1 bot" }));
      expect(within(row).getByText("pagerduty bot")).toBeTruthy();
      expect(addToBot(row)).toBeNull();
    },
  );

  it("shows a viewer the line and the bots, and nothing to press", async () => {
    const { harness } = mountPagerDuty("viewer", connectedRow("webhook_off"));
    const row = await rowWithUsageRead(
      harness,
      SWITCHED_OFF,
      new OneBotUsageClient("pagerduty"),
    );

    expect(within(row).getByRole("button", { name: "1 bot" })).toBeTruthy();
    expect(offeredBy(row)).toEqual([]);
  });

  it("stays connected with no Switch on while the webhook is only paused", async () => {
    const { harness } = mountPagerDuty(
      "editor",
      connectedRow("webhook_paused"),
    );
    renderPage(harness);

    const row = await pagerDutyRow(CONNECTED);
    await settled(harness);
    expect(offeredBy(row)).not.toContain(SWITCH_ON);
  });

  it("leaves another service's row alone, whatever its status reason says", async () => {
    const harness = mountServiceRows("editor", () => [
      sentryServiceRow({
        status: "connected",
        statusReason: "webhook_off",
        approval: null,
        tools: null,
      }),
    ]);
    renderPage(harness);

    await settled(harness);
    await waitFor(() =>
      expect(standingOf(connectorNamed("Sentry"))).toBe("Connected · Acme"),
    );
    expect(offeredBy(connectorNamed("Sentry"))).toEqual(["Disconnect"]);
  });

  it("stands before a connected service", async () => {
    const harness = mountServiceRows("editor", () => [
      { ...slackServiceRow(null, true), tools: null },
      connectedRow("webhook_off"),
    ]);
    renderPage(harness);

    await pagerDutyRow(SWITCHED_OFF);
    await settled(harness);
    expect(listedConnectors().rows).toEqual(["PagerDuty", "Slack"]);
  });

  it("is not hidden by a Connect that failed before the list said connected", async () => {
    const { harness, change } = mountPagerDuty("editor", {
      ...disconnectedService("pagerduty"),
      tools: null,
      events: { status: "disconnected", installs: [] },
    });
    await mountConnectorReturns(harness, {
      prepare: () => wireRefusal(409, "connector_access_denied", null),
    });
    renderPage(harness);
    await press("PagerDuty", "Connect");
    await waitForOffer(() =>
      expect(offeredBy(connectorNamed("PagerDuty"))).toContain("Try again"),
    );

    change(connectedRow("webhook_off"));
    await rereadServices(harness);
    await settled(harness);

    const row = await pagerDutyRow(SWITCHED_OFF);
    expect(offeredBy(row)).toContain(SWITCH_ON);
    expect(offeredBy(row)).not.toContain("Try again");
  });
});

describe("Switching PagerDuty's webhook on", () => {
  it("sends one request for two quick presses and holds the row until the list was read again", async () => {
    const { harness, change } = mountPagerDuty(
      "editor",
      connectedRow("webhook_off"),
    );
    harness.cloudResponses.set(SWITCH_ON_ROUTE, () => {
      change(connectedRow(null));
      return jsonAnswer(200, { state: "on" });
    });
    renderPage(harness);
    const row = await pagerDutyRow(SWITCHED_OFF);
    await settled(harness);
    const heldSwitch = holdNext(harness, SWITCH_ON_ROUTE);
    const button = within(row).getByRole("button", { name: SWITCH_ON });
    const more = within(row).getByRole("button", {
      name: "More for PagerDuty",
    });
    const before = harness.cloudRequests.length;

    await withHeldConnectorNotifications(async () => {
      act(() => {
        fireEvent.click(button);
        fireEvent.click(button);
      });
      await heldSwitch.asked();
    });
    await waitFor(() => expect(button).toHaveProperty("disabled", true));
    expect(within(button).getByTestId("muted-agent-spinner")).toBeTruthy();
    expect(more.getAttribute("aria-disabled")).toBe("true");

    const heldRead = holdNext(harness, SERVICES_READ);
    heldSwitch.release(null);
    await heldRead.asked();
    expect(button).toHaveProperty("disabled", true);
    expect(more.getAttribute("aria-disabled")).toBe("true");

    heldRead.release(null);
    await pagerDutyRow(CONNECTED);
    await settled(harness);
    expect(more.getAttribute("aria-disabled")).toBeNull();
    expect(authnWritesSince(harness, before)).toEqual([
      {
        method: "POST",
        path: SWITCH_ON_PATH,
        body: {
          installKey: SENTRY_ACTION_SNAPSHOT.install.installKey,
          ownershipGeneration:
            SENTRY_ACTION_SNAPSHOT.install.ownershipGeneration,
        },
      },
    ]);
  });

  it.each([
    {
      refusal: "a changed connection",
      status: 409,
      body: { code: "connector_install_changed" },
      line: "This connector changed. Try again.",
    },
    {
      refusal: "PagerDuty's refusal",
      status: 403,
      body: {
        code: "connector_provider_refused",
        reason: "service_permission",
      },
      line: "Couldn't switch the webhook on. Try again.",
    },
  ])(
    "says $refusal, keeps Switch on, and drops the line once a press succeeds",
    async ({ status, body, line }) => {
      const { harness, change } = mountPagerDuty(
        "editor",
        connectedRow("webhook_off"),
      );
      harness.cloudResponses.set(SWITCH_ON_ROUTE, () =>
        jsonAnswer(status, body),
      );
      renderPage(harness);
      await pagerDutyRow(SWITCHED_OFF);

      await press("PagerDuty", SWITCH_ON);

      expect(await screen.findByText(line)).toBeTruthy();
      await settled(harness);
      expect(offeredBy(connectorNamed("PagerDuty"))).toContain(SWITCH_ON);

      harness.cloudResponses.set(SWITCH_ON_ROUTE, () => {
        change(connectedRow(null));
        return jsonAnswer(200, { state: "on" });
      });
      await press("PagerDuty", SWITCH_ON);

      await pagerDutyRow(CONNECTED);
      await settled(harness);
      expect(screen.queryByText(line)).toBeNull();
    },
  );
});

/** PagerDuty with its tools server signed in, beside events PagerDuty ended. */
function mountAccessEndedWithTools(): TeamPageHarness {
  const declaration = serverDeclaration(
    SELECTED_TOOLS_SERVER_ID,
    "pagerduty",
    catalogueEntryById("pagerduty").url,
    { key: "pagerduty", revision: 1, toolToggles: {}, offFor: [] },
  );
  return mountEnvPage({
    servers: () => [declaration],
    hostServers: [],
    revision: () => "1",
    mcpServers: () => ({ servers: [connectedOAuthAuthnServer(declaration)] }),
    services: () => ({
      connectors: [
        {
          ...accessEnded,
          tools: { status: "connected", serverId: SELECTED_TOOLS_SERVER_ID },
          actionSnapshot: {
            tools: {
              serverId: SELECTED_TOOLS_SERVER_ID,
              updatedAt: "2026-12-12T08:30:00.000Z",
            },
            install: SENTRY_ACTION_SNAPSHOT.install,
          },
        },
      ],
    }),
  });
}

describe("PagerDuty's row once PagerDuty ended the connection", () => {
  it.each([
    {
      tools: "no tools server",
      mount: () => mountPagerDuty("editor", accessEnded).harness,
    },
    {
      tools: "a signed-in tools server",
      mount: mountAccessEndedWithTools,
    },
  ])(
    "keeps its bots, offers Reconnect and disconnects, with $tools",
    async ({ mount }) => {
      const harness = mount();
      harness.cloudResponses.set(disconnectRoute("pagerduty"), () =>
        jsonAnswer(200, { status: "disconnected" }),
      );
      const row = await rowWithUsageRead(
        harness,
        "Not connected",
        new OneBotUsageClient("pagerduty"),
      );

      expect(within(row).getByRole("button", { name: "1 bot" })).toBeTruthy();
      expect(offeredBy(row)).toContain("Reconnect");
      expect(menuOf(row)).toContain("Disconnect");
      expect(requestsOf(harness, disconnectRoute("pagerduty"))).toBe(0);

      choose(row, "Disconnect");
      await screen.findByRole("dialog");
      confirmDisconnect();

      await settled(harness);
      expect(requestsOf(harness, disconnectRoute("pagerduty"))).toBe(1);
    },
  );
});

describe("Adding PagerDuty to a bot from its row", () => {
  it("opens PagerDuty's picker on a connected row that no bot uses", async () => {
    const { harness } = mountPagerDuty("editor", connectedRow(null));
    const row = await rowWithUsageRead(
      harness,
      CONNECTED,
      new NoBotUsageClient("pagerduty"),
    );

    const button = within(row).getByRole("button", { name: "Add to a bot" });
    fireEvent.pointerDown(button, { button: 0 });
    fireEvent.click(button);

    expect(
      await screen.findByRole("menu", { name: "Add PagerDuty to a bot" }),
    ).toBeTruthy();
  });
});

function member(
  name: string | null,
  effectiveRole: "admin" | "editor" | "viewer",
) {
  const id = name ?? "nameless";
  return {
    id,
    email: "",
    user: { id, name, avatarUrl: null },
    effectiveRole,
    linkedPlan: false,
    inviteState: "accepted",
    invitedAddress: null,
  };
}

function membersAnswer(
  changers: readonly object[],
): EnvironmentTransportAnswer {
  return jsonAnswer(200, {
    members: [...changers, member("Val Ortiz", "viewer")],
    viewer: {
      effectiveRole: "viewer",
      legacyRoleNoticeSeenAt: null,
      legacyMembers: [],
    },
  });
}

/**
 * How each read of the members' names stands. The request log can't tell it
 * from the environment list's own read of the person's seat, on the same route.
 */
function namesReads(harness: TeamPageHarness): string[] {
  return harness.queryClient
    .getQueryCache()
    .findAll({
      predicate: (query) => query.queryKey.includes("environment.members"),
    })
    .map((query) => query.state.status);
}

/** The heading over the tiles, with the count of them after its words. */
function tilesHeading(words: string): Promise<HTMLElement> {
  return screen.findByRole("heading", {
    name: new RegExp(`^${words} \\d+$`, "u"),
  });
}

describe("The heading over the connectors that can be added", () => {
  it.each([
    {
      people: "one person",
      answer: membersAnswer([member("Dana Reed", "editor")]),
      words: "Ask Dana Reed to add one",
      read: "success",
    },
    {
      people: "two people",
      answer: membersAnswer([
        member("Dana Reed", "editor"),
        member("Sam Rivera", "admin"),
      ]),
      words: "Ask Dana Reed or Sam Rivera to add one",
      read: "success",
    },
    {
      people:
        "one person, one known by an email address and one without a name",
      answer: membersAnswer([
        member("Dana Reed", "editor"),
        member("sam@acme.example", "admin"),
        member(null, "editor"),
      ]),
      words: "Ask Dana Reed to add one",
      read: "success",
    },
    {
      people: "three people",
      answer: membersAnswer([
        member("Dana Reed", "editor"),
        member("Sam Rivera", "admin"),
        member("Kim Sato", "editor"),
      ]),
      words: "Ask an admin to add one",
      read: "success",
    },
    {
      people: "nobody, as the members read failed",
      answer: jsonAnswer(500, { code: "unavailable" }),
      words: "Ask an admin to add one",
      read: "error",
    },
  ])(
    "tells a viewer whom to ask, when those who can change the environment are $people",
    async ({ answer, words, read }) => {
      const harness = mountServiceRows("viewer", () => []);
      harness.cloudResponses.set(MEMBERS_ROUTE, () => answer);
      renderPage(harness);

      // Until the names are read the heading says to ask an admin.
      await waitFor(() => expect(namesReads(harness)).toEqual([read]));

      expect(await tilesHeading(words)).toBeTruthy();
    },
  );

  it("says Add a connector to an editor, without reading anyone's name", async () => {
    const harness = mountServiceRows("editor", () => []);
    renderPage(harness);

    expect(await tilesHeading("Add a connector")).toBeTruthy();
    await settled(harness);
    expect(namesReads(harness)).toEqual([]);
  });
});
