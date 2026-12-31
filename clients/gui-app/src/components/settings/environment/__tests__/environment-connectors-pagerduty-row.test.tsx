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
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  CONNECTOR_ACCESS_ENDED,
  type EnvironmentConnectorSummary,
} from "@traycer/protocol/environment/connector-installs";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { refreshConnectorReturns } from "@/components/settings/environment/connector-return-broker";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import {
  mountConnectorReturns,
  offerPagerDuty,
  WIRE_PHASE_ID,
  wireEnvelope,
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
  mountServiceRowsOf,
  pagerDutyServiceRow,
  press,
  rereadServices,
  sentryServiceRow,
  serverDeclaration,
  settled,
  slackServiceRow,
} from "./environment-connectors-plain-row-support";
import {
  personalPoolSource,
  poolSource,
  type TeamPageHarness,
} from "./team-configuration-test-support";

const SWITCH_ON_PATH = `${BASE}/connector-services/pagerduty/webhook/switch-on`;
const SWITCH_ON_ROUTE = `POST ${SWITCH_ON_PATH}`;
const MEMBERS_ROUTE = `GET ${BASE}/members`;
const SWITCH_ON = "Switch on PagerDuty";
const CONNECTED = "Connected · acme";
const SWITCHED_OFF = "Webhook switched off in PagerDuty";
const DELETED = "Webhook deleted in PagerDuty";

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
  if (first === NEVER_CONNECTED) offerPagerDuty();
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
      expect.objectContaining({ op: "usage.list", part: "others" }),
      expect.anything(),
    ),
  );
  await settled(harness);
  return pagerDutyRow(line);
}

function addToBot(row: HTMLElement): HTMLElement | null {
  return within(row).queryByRole("button", { name: "Add a bot" });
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

      expect(offeredBy(row)).toEqual([SWITCH_ON, "Disconnect for Acme"]);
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
    expect(offeredBy(connectorNamed("Sentry"))).toEqual([
      "Disconnect for Acme",
    ]);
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
    const { harness, change } = mountPagerDuty("editor", NEVER_CONNECTED);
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
      refusal: "a failure",
      status: 503,
      body: { code: "connector_unavailable" },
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

  it("shows Disconnecting over a Switch on refusal and restores it on failure", async () => {
    const { harness } = mountPagerDuty(
      "editor",
      connectedRow("webhook_deleted"),
    );
    harness.cloudResponses.set(SWITCH_ON_ROUTE, () =>
      jsonAnswer(403, {
        code: "connector_provider_refused",
        reason: "webhook_limit",
      }),
    );
    const route = disconnectRoute("pagerduty");
    harness.cloudResponses.set(route, () =>
      jsonAnswer(503, { code: "connector_unavailable" }),
    );
    const held = holdNext(harness, route);
    renderPage(harness);
    await pagerDutyRow(DELETED);
    await press("PagerDuty", SWITCH_ON);
    const line = "acme already has 10 webhooks, PagerDuty's limit";
    await pagerDutyRow(line);
    await settled(harness);
    await press("PagerDuty", "Disconnect for Acme");
    confirmDisconnect();
    try {
      await held.asked();
      await pagerDutyRow("Disconnecting");
    } finally {
      held.release(null);
    }
    await screen.findByText("Couldn't disconnect. Try again.");
    await pagerDutyRow(line);
  });

  it.each([
    {
      reason: "webhook_limit",
      line: "acme already has 10 webhooks, PagerDuty's limit",
      way: "Open PagerDuty",
    },
    {
      reason: "service_permission",
      line: "A PagerDuty admin has to connect this",
      way: "Copy message",
    },
  ])(
    "says PagerDuty's own refusal in the row until the webhook is on ($reason)",
    async ({ reason, line, way }) => {
      const { harness, change } = mountPagerDuty(
        "editor",
        connectedRow("webhook_deleted"),
      );
      harness.cloudResponses.set(SWITCH_ON_ROUTE, () =>
        jsonAnswer(403, { code: "connector_provider_refused", reason }),
      );
      renderPage(harness);
      await pagerDutyRow(DELETED);

      await press("PagerDuty", SWITCH_ON);

      const refused = await pagerDutyRow(line);
      await settled(harness);
      expect(offeredBy(refused)).toEqual([
        way,
        SWITCH_ON,
        "Disconnect for Acme",
      ]);
      expect(screen.queryByText(/Try again/u)).toBeNull();

      change(connectedRow(null));
      await rereadServices(harness);
      await pagerDutyRow(CONNECTED);
      change(connectedRow("webhook_deleted"));
      await rereadServices(harness);
      await pagerDutyRow(DELETED);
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
      expect(menuOf(row)).toContain("Disconnect for Acme");
      expect(requestsOf(harness, disconnectRoute("pagerduty"))).toBe(0);

      choose(row, "Disconnect for Acme");
      await screen.findByRole("dialog");
      confirmDisconnect();

      await settled(harness);
      expect(requestsOf(harness, disconnectRoute("pagerduty"))).toBe(1);
    },
  );
});

/** Answers that only bots this person may not see use PagerDuty. */
class UnseenBotUsageClient extends NoBotUsageClient {
  override async send(
    request: BotConnectorSettingsRequest,
  ): Promise<BotConnectorSettingsResult> {
    const result = await super.send(request);
    if (result.kind !== "ok" || result.answer.op !== "usage.list")
      return result;
    const { usage } = result.answer;
    return {
      kind: "ok",
      answer: {
        op: "usage.list",
        usage: {
          ...usage,
          installs: usage.installs.map((row) => ({ ...row, moreBots: true })),
        },
      },
    };
  }
}

/** Hold the read that counts PagerDuty bots until the release. */
function holdUsage(client: OneBotUsageClient, next: OneBotUsageClient) {
  const answer = Promise.withResolvers<undefined>();
  let asked = false;
  vi.spyOn(client, "send").mockImplementation(async (request) => {
    if (request.op === "usage.list" && request.part === "others") {
      asked = true;
      await answer.promise;
    }
    return next.send(request);
  });
  return {
    asked: () => waitFor(() => expect(asked).toBe(true)),
    release: () => answer.resolve(undefined),
  };
}

/** PagerDuty's row right after its Connect, whose bots are still being read. */
async function justConnected(
  before: EnvironmentConnectorSummary,
  action: "Connect" | "Reconnect",
  usage: {
    readonly before: OneBotUsageClient;
    readonly after: OneBotUsageClient;
  },
) {
  const { harness, change } = mountPagerDuty("editor", before);
  let approved = false;
  await mountConnectorReturns(harness, {
    attempt: (call, operation) =>
      operation === "status" && approved
        ? wireEnvelope(
            call,
            {
              kind: "connected",
              actionSnapshot: SENTRY_ACTION_SNAPSHOT,
              githubLink: null,
            },
            WIRE_PHASE_ID,
          )
        : null,
  });
  await renderPageWithBots(harness, usage.before);
  await waitFor(() => connectorNamed("PagerDuty"));
  await settled(harness);
  await press("PagerDuty", action);
  const waiting = await pagerDutyRow("Finish connecting in your browser");
  await waitFor(() =>
    expect(
      within(waiting).getByRole("button", { name: "Having trouble?" }),
    ).toHaveProperty("disabled", false),
  );
  act(() => within(waiting).getByRole("button", { name: "Cancel" }).focus());

  const held = holdUsage(usage.before, usage.after);
  change(connectedRow(null));
  approved = true;
  act(() => refreshConnectorReturns());
  await held.asked();
  const row = await pagerDutyRow(CONNECTED);
  return { harness, row, release: held.release };
}

const NEVER_CONNECTED: EnvironmentConnectorSummary = {
  ...disconnectedService("pagerduty"),
  tools: null,
  events: { status: "disconnected", installs: [] },
};

describe("PagerDuty's row right after a finished Connect", () => {
  it.each([
    {
      bots: "one bot",
      after: new OneBotUsageClient("pagerduty"),
      button: "1 bot",
    },
    {
      bots: "no bot",
      after: new NoBotUsageClient("pagerduty"),
      button: "0 bots",
    },
    {
      bots: "none this person may see",
      after: new UnseenBotUsageClient("pagerduty"),
      button: "More for PagerDuty",
    },
  ])(
    "says Connected before its bots are read, then takes focus to them ($bots)",
    async ({ after, button }) => {
      const { row, release } = await justConnected(NEVER_CONNECTED, "Connect", {
        before: new OneBotUsageClient(),
        after,
      });

      await waitFor(() => expect(document.activeElement).toBe(row));
      expect(
        within(row)
          .getAllByRole("button")
          .map((control) => control.getAttribute("aria-label")),
      ).toEqual(["More for PagerDuty"]);
      expect(within(row).queryByText(/bot/iu)).toBeNull();

      release();

      const shown = await within(row).findByRole("button", { name: button });
      expect(within(row).queryByText("Bot count unavailable")).toBeNull();
      await waitFor(() => expect(document.activeElement).toBe(shown));
    },
  );

  it("leaves focus where the person put it while the bots were read", async () => {
    const { harness, row, release } = await justConnected(
      NEVER_CONNECTED,
      "Connect",
      {
        before: new OneBotUsageClient(),
        after: new NoBotUsageClient("pagerduty"),
      },
    );
    const more = within(row).getByRole("button", {
      name: "More for PagerDuty",
    });
    act(() => more.focus());

    release();

    await within(row).findByRole("button", { name: "Add a bot" });
    await settled(harness);
    expect(document.activeElement).toBe(more);
  });

  it("keeps the bots it had while they are read again after a Reconnect", async () => {
    const { harness, row, release } = await justConnected(
      accessEnded,
      "Reconnect",
      {
        before: new OneBotUsageClient("pagerduty"),
        after: new OneBotUsageClient("pagerduty"),
      },
    );

    const bots = within(row).getByRole("button", { name: "1 bot" });
    await waitFor(() => expect(document.activeElement).toBe(bots));

    release();

    await settled(harness);
    expect(document.activeElement).toBe(bots);
  });
});

it("shows the teammate who connected PagerDuty while this row was waiting", async () => {
  const { harness, change } = mountPagerDuty("editor", NEVER_CONNECTED);
  await mountConnectorReturns(harness, {});
  const client = new OneBotUsageClient("pagerduty");
  const send = client.send.bind(client);
  client.send = async (request) => {
    const result = await send(request);
    if (result.kind === "ok" && result.answer.op === "usage.list") {
      result.answer.usage.installs = result.answer.usage.installs.map(
        (install) => ({
          ...install,
          connectedBy: "user-sam",
        }),
      );
    }
    return result;
  };
  await renderPageWithBots(harness, client);
  await waitFor(() => connectorNamed("PagerDuty"));
  await settled(harness);
  await press("PagerDuty", "Connect");

  const waiting = await pagerDutyRow("Finish connecting in your browser");
  expect(
    within(waiting).getByRole("button", { name: "Open the page again" }),
  ).toBeTruthy();

  change(connectedRow(null));
  await rereadServices(harness);
  await settled(harness);

  const row = await pagerDutyRow(CONNECTED);
  expect(row).not.toBe(waiting);
  expect(row.textContent).toContain("Connected by a teammate just now.");
});

describe("Adding PagerDuty to a bot from its row", () => {
  it("keeps Add a bot beside the count when bots already use it", async () => {
    const { harness } = mountPagerDuty("editor", connectedRow(null));
    const row = await rowWithUsageRead(
      harness,
      CONNECTED,
      new OneBotUsageClient("pagerduty"),
    );

    expect(within(row).getByRole("button", { name: "1 bot" })).toBeTruthy();
    expect(addToBot(row)).not.toBeNull();
    fireEvent.click(within(row).getByRole("button", { name: "1 bot" }));
    expect(within(row).getByText("pagerduty bot")).toBeTruthy();
  });

  it("keeps the count and Add a bot controls when no bot uses it", async () => {
    const { harness } = mountPagerDuty("editor", connectedRow(null));
    const row = await rowWithUsageRead(
      harness,
      CONNECTED,
      new NoBotUsageClient("pagerduty"),
    );

    fireEvent.click(within(row).getByRole("button", { name: "0 bots" }));
    expect(within(row).getByText("No bots yet")).toBeTruthy();
    expect(addToBot(row)).not.toBeNull();
  });

  it("opens PagerDuty's picker on a connected row that no bot uses", async () => {
    const { harness } = mountPagerDuty("editor", connectedRow(null));
    const row = await rowWithUsageRead(
      harness,
      CONNECTED,
      new NoBotUsageClient("pagerduty"),
    );

    const button = within(row).getByRole("button", { name: "Add a bot" });
    fireEvent.pointerDown(button, { button: 0 });
    fireEvent.click(button);

    expect(
      await screen.findByRole("dialog", { name: "Add PagerDuty to a bot" }),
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
function tilesHeading(): Promise<HTMLElement> {
  return screen.findByRole("heading", { name: /^Add a connector \d+$/u });
}

describe("Whom to ask, over the connectors that can be added", () => {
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

      // Until the names are read the line says to ask an admin.
      await waitFor(() => expect(namesReads(harness)).toEqual([read]));

      expect(await screen.findByText(words)).toBeTruthy();
      expect(await tilesHeading()).toBeTruthy();
    },
  );

  it.each([
    { person: "an editor", source: poolSource("editor") },
    {
      person: "a member whose role couldn't be read",
      source: { ...poolSource("viewer"), effectiveRole: null },
    },
    {
      person: "the owner of a Personal that is read-only here",
      source: {
        ...personalPoolSource(),
        environmentId: "env-a",
        transportReadOnly: true,
      },
    },
  ])("says nothing of it to $person, and names nobody", async ({ source }) => {
    const harness = mountServiceRowsOf(source, () => []);
    harness.cloudResponses.set(MEMBERS_ROUTE, () =>
      membersAnswer([member("Dana Reed", "admin")]),
    );
    renderPage(harness);

    expect(await tilesHeading()).toBeTruthy();
    await settled(harness);
    expect(screen.queryByText(/^Ask /u)).toBeNull();
    expect(namesReads(harness)).toEqual([]);
  });

  it("stands at the top of its part for a viewer whose list has two", async () => {
    const { harness } = mountPagerDuty("viewer", connectedRow(null));
    harness.cloudResponses.set(MEMBERS_ROUTE, () =>
      membersAnswer([member("Dana Reed", "editor")]),
    );
    renderPage(harness);
    await pagerDutyRow(CONNECTED);

    const line = await screen.findByText("Ask Dana Reed to add one");
    const tab = screen.getByRole("tab", { name: /^Add a connector \d+$/u });
    const part = document.getElementById(
      tab.getAttribute("aria-controls") ?? "",
    );
    expect(part?.contains(line)).toBe(true);
    expect(part?.textContent.startsWith("Ask Dana Reed to add one")).toBe(true);
    expect(part?.hidden).toBe(true);

    await userEvent.click(tab);

    expect(part?.hidden).toBe(false);
  });

  it("says nothing more than the switch to an editor whose list has two", async () => {
    const { harness } = mountPagerDuty("editor", connectedRow(null));
    renderPage(harness);
    await pagerDutyRow(CONNECTED);
    await settled(harness);

    expect(
      screen.getByRole("tab", { name: /^Add a connector \d+$/u }),
    ).toBeTruthy();
    expect(screen.queryByText(/^Ask /u)).toBeNull();
    expect(namesReads(harness)).toEqual([]);
  });
});
