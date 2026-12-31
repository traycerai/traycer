import { withRouter } from "@/__tests__/connector-router";
import {
  authnWritesSince,
  connectorHandOver,
} from "./environment-mcp-servers-test-support";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { holdingNotifications } from "@/components/settings/secrets/__tests__/secret-row-test-support";
import {
  SPINNER,
  menuProgress,
} from "./environment-connectors-github-test-support";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import type { EnvironmentMcpServerDeclaration } from "@traycer/protocol/host/environment/configuration-contracts";
import {
  MCP_SERVERS_PATH,
  SELECTED_TOOLS_SERVER_ID,
  confirmDisconnect,
} from "./environment-connectors-support";
import {
  CUSTOM_NAME,
  answerWith,
  catalogueEntryById,
  connectedOAuthAuthnServer,
  mountEnvPage,
  press,
  serverDeclaration,
  settled,
  slackServiceRow,
  startedOAuthAuthnServer,
} from "./environment-connectors-plain-row-support";
import {
  connectorNamed,
  isTile,
  offeredBy,
  standingOf,
  waitForOffer,
} from "./connector-list-test-support";
import {
  SLACK_DISCONNECT_PATH,
  pastedTokenServer,
  connectedToolsService,
  PAGERDUTY_DISCONNECT_PATH,
  DISCORD_DISCONNECT_PATH,
  connectedEvents,
  disconnectedService,
  mountPastedPagerDuty,
  mountBrowserSignIn,
  mountDiscord,
  moreOf,
  disconnectEntry,
  offersDisconnect,
} from "./environment-connectors-plain-row-fixtures";

function noSignInServer(declaration: EnvironmentMcpServerDeclaration) {
  return {
    ...startedOAuthAuthnServer(declaration),
    status: "CONNECTED",
    authType: "NO_AUTH" as const,
  };
}

/** A service holding one saved server, until removing that server answers. */
function mountRemovableService(options: {
  readonly id: string;
  readonly server: (declaration: EnvironmentMcpServerDeclaration) => unknown;
  readonly events: unknown;
  readonly answered: Promise<void>;
}) {
  const entry = catalogueEntryById(options.id);
  const declaration = serverDeclaration(
    SELECTED_TOOLS_SERVER_ID,
    options.id,
    entry.url,
    { key: options.id, revision: 1, toolToggles: {}, offFor: [] },
  );
  const service = {
    ...connectedToolsService(options.id, SELECTED_TOOLS_SERVER_ID),
    events: options.events,
  };
  let removed = false;
  const harness = mountEnvPage({
    servers: () => (removed ? [] : [declaration]),
    hostServers: [],
    revision: () => "1",
    mcpServers: () => ({
      servers: removed ? [] : [options.server(declaration)],
    }),
    services: () => ({
      connectors: [removed ? disconnectedService(options.id) : service],
    }),
  });
  const serverPath = `${MCP_SERVERS_PATH}/${SELECTED_TOOLS_SERVER_ID}`;
  harness.cloudResponses.set(`DELETE ${serverPath}`, async () => {
    await options.answered;
    removed = true;
    return { status: 200, text: JSON.stringify({ deleted: true }) };
  });
  return { harness, service, serverPath };
}

const DISCONNECT_PRESSES = [
  {
    disconnect: "a browser-signed-in service",
    row: "Slack",
    mount: (answered: Promise<void>) => mountBrowserSignIn("slack", answered),
  },
  {
    disconnect: "a service's tools alone",
    row: "Notion",
    mount: (answered: Promise<void>) => mountBrowserSignIn("notion", answered),
  },
  {
    disconnect: "an events-only service",
    row: "Discord",
    mount: mountDiscord,
  },
];

/** A hand-added server with a pasted token, until it is removed. */
function mountHandAdded() {
  const declaration = serverDeclaration(
    SELECTED_TOOLS_SERVER_ID,
    CUSTOM_NAME,
    "https://tools.example.com/mcp",
    null,
  );
  let removed = false;
  const harness = mountEnvPage({
    servers: () => (removed ? [] : [declaration]),
    hostServers: [],
    revision: () => "1",
    mcpServers: () => ({
      servers: removed ? [] : [pastedTokenServer(declaration)],
    }),
    services: () => ({ connectors: [] }),
  });
  harness.cloudResponses.set(
    `DELETE ${MCP_SERVERS_PATH}/${SELECTED_TOOLS_SERVER_ID}`,
    () => {
      removed = true;
      return { status: 200, text: JSON.stringify({ deleted: true }) };
    },
  );
  return harness;
}

const FOUR_SERVICES = ["Slack", "Notion", "Discord", "Teams"];

/** Slack and Notion signed in through the browser, Discord and Teams on events alone. */
function mountFourServices(answered: Promise<void>) {
  const notionId = "11111111-1111-4111-8111-111111111111";
  const item = (key: string) => ({
    key,
    revision: 1,
    toolToggles: {},
    offFor: [],
  });
  const slack = serverDeclaration(
    SELECTED_TOOLS_SERVER_ID,
    "slack",
    catalogueEntryById("slack").url,
    item("slack"),
  );
  const notion = serverDeclaration(
    notionId,
    "notion",
    catalogueEntryById("notion").url,
    item("notion"),
  );
  const harness = mountEnvPage({
    servers: () => [slack, notion],
    hostServers: [],
    revision: () => "1",
    mcpServers: () => ({
      servers: [
        connectedOAuthAuthnServer(slack),
        connectedOAuthAuthnServer(notion),
      ],
    }),
    services: () => ({
      connectors: [
        {
          ...slackServiceRow(SELECTED_TOOLS_SERVER_ID, true),
          tools: { status: "connected", serverId: SELECTED_TOOLS_SERVER_ID },
        },
        connectedToolsService("notion", notionId),
        { catalogueId: "discord", tools: null, ...connectedEvents("discord") },
        { catalogueId: "teams", tools: null, ...connectedEvents("teams") },
      ],
    }),
  });
  for (const [route, body] of [
    [SLACK_DISCONNECT_PATH, { status: "disconnected" }],
    [DISCORD_DISCONNECT_PATH, { status: "disconnected" }],
    [
      `${MCP_SERVERS_PATH}/${notionId}/disconnect`,
      { server: connectedOAuthAuthnServer(notion) },
    ],
  ] as const)
    harness.cloudResponses.set(`POST ${route}`, async () => {
      await answered;
      return { status: 200, text: JSON.stringify(body) };
    });
  return harness;
}

describe("Removing a connected service", () => {
  it.each([
    {
      holding: "a pasted token",
      id: "square",
      server: pastedTokenServer,
      events: null,
      actions: ["Tools", "Disconnect for Acme"],
    },
    {
      holding: "no sign-in to make",
      id: "context7",
      server: noSignInServer,
      events: null,
      actions: ["Tools", "Disconnect for Acme"],
    },
    {
      holding: "a pasted token and unconnected events",
      id: "linear",
      server: pastedTokenServer,
      events: { status: "disconnected", installs: [] },
      actions: ["Reconnect", "Tools", "Disconnect for Acme"],
    },
  ])(
    "asks before disconnecting $id holding $holding, then removes the server with the row's fence",
    async ({ id, server, events, actions }) => {
      const entry = catalogueEntryById(id);
      const { harness, service, serverPath } = mountRemovableService({
        id,
        server,
        events,
        answered: Promise.resolve(),
      });

      render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
      await waitForOffer(() =>
        expect(offeredBy(connectorNamed(entry.name))).toEqual(actions),
      );
      expect(isTile(connectorNamed(entry.name))).toBe(false);
      await press(entry.name, actions[actions.length - 1]);
      const first = within(await screen.findByRole("dialog"));
      // Linear's question names the team.
      const asks =
        id === "linear"
          ? "Disconnect Linear for Acme?"
          : `Disconnect ${entry.name}?`;
      expect(first.getByText(asks)).toBeTruthy();
      fireEvent.click(first.getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await settled(harness);
      expect(authnWritesSince(harness, 0)).toEqual([]);

      await press(entry.name, actions[actions.length - 1]);
      const confirm = within(await screen.findByRole("dialog")).getByRole(
        "button",
        { name: "Disconnect" },
      );
      await waitFor(() => expect(confirm).toHaveProperty("disabled", false));
      fireEvent.click(confirm);
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await settled(harness);
      expect(authnWritesSince(harness, 0)).toEqual([
        {
          method: "DELETE",
          path: serverPath,
          body: {
            catalogueId: id,
            actionSnapshot: service.actionSnapshot,
          },
        },
      ]);
    },
  );

  it.each(["Slack", "Notion", "Discord"])(
    "shows progress in %s's Disconnect alone while the other services' are disabled",
    async (pressed) => {
      const answer = Promise.withResolvers<void>();
      const harness = mountFourServices(answer.promise);
      const computer = Promise.withResolvers<void>();
      connectorHandOver.mockReturnValueOnce(computer.promise);
      const disconnects = () =>
        FOUR_SERVICES.map((name) => [name, menuProgress(moreOf(name))]);

      render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
      await waitForOffer(() =>
        expect(
          FOUR_SERVICES.map((name) => offeredBy(connectorNamed(name))),
        ).toEqual([
          ["Tools", "Disconnect for Acme"],
          ["Tools", "Disconnect for Acme"],
          ["Disconnect for Acme"],
          ["Disconnect for Acme"],
        ]),
      );
      await press(pressed, disconnectEntry(pressed));
      confirmDisconnect();
      await waitFor(() => expect(authnWritesSince(harness, 0)).toHaveLength(1));

      await waitFor(() =>
        expect(disconnects()).toEqual(
          FOUR_SERVICES.map((name) => [
            name,
            { held: true, spinner: name === pressed },
          ]),
        ),
      );
      answer.resolve();
      await waitFor(() =>
        expect(connectorHandOver).toHaveBeenCalledWith("env-a"),
      );
      expect(menuProgress(moreOf(pressed))).toEqual({
        held: true,
        spinner: true,
      });
      computer.resolve();
      await settled(harness);
      // The tools row releases after the list's last notification is drawn.
      await waitFor(() =>
        expect(disconnects()).toEqual(
          FOUR_SERVICES.map((name) => [name, { held: false, spinner: false }]),
        ),
      );
      expect(document.querySelector(SPINNER)).toBeNull();
    },
  );

  it("keeps Notion disconnecting when both lists refresh before the write settles", async () => {
    const { harness } = mountRemovableService({
      id: "notion",
      server: pastedTokenServer,
      events: null,
      answered: Promise.resolve(),
    });
    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    await offersDisconnect("Notion");
    await settled(harness);
    const row = connectorNamed("Notion");
    await press("Notion", "Disconnect for Acme");
    // Both reads finish before React draws them. The dialog has already closed.
    await holdingNotifications(async () => {
      confirmDisconnect();
      expect(standingOf(row)).toBe("Disconnecting");
      await waitFor(() =>
        expect(connectorHandOver).toHaveBeenCalledWith("env-a"),
      );
      await settled(harness);
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(standingOf(row)).toBe("Disconnecting");
    });
    await waitFor(() => expect(isTile(connectorNamed("Notion"))).toBe(true));
  });

  it("shows progress in Disconnect while the confirmed removal is in flight", async () => {
    const answer = Promise.withResolvers<void>();
    const { harness } = mountRemovableService({
      id: "square",
      server: pastedTokenServer,
      events: null,
      answered: answer.promise,
    });

    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    await offersDisconnect("Square");
    // Held by reference: the open confirm hides the row from role queries.
    const row = connectorNamed("Square");
    const more = moreOf("Square");
    await press("Square", "Disconnect for Acme");
    const confirm = within(await screen.findByRole("dialog")).getByRole(
      "button",
      { name: "Disconnect" },
    );
    await waitFor(() => expect(confirm).toHaveProperty("disabled", false));
    fireEvent.click(confirm);
    await waitFor(() => expect(authnWritesSince(harness, 0)).toHaveLength(1));

    try {
      await waitFor(() =>
        expect(menuProgress(more)).toEqual({ held: true, spinner: true }),
      );
      expect(standingOf(row)).toBe("Disconnecting");
    } finally {
      answer.resolve();
    }
    await settled(harness);
  });

  it("refuses Disconnect and rereads the list while it lacks the server only the stamp names, then asks", async () => {
    const { harness } = mountPastedPagerDuty({
      serverName: "team-pager",
      toolsNamed: false,
      answered: Promise.resolve(),
    });
    const listTheServer = answerWith(harness, `GET ${MCP_SERVERS_PATH}`, {
      status: 200,
      text: JSON.stringify({ servers: [] }),
    });

    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    await offersDisconnect("PagerDuty");
    await settled(harness);
    expect(screen.queryByText("Couldn't disconnect. Try again.")).toBeNull();
    listTheServer();
    await press("PagerDuty", "Disconnect for Acme");

    expect(
      await screen.findByText("Couldn't disconnect. Try again."),
    ).toBeTruthy();
    await settled(harness);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(authnWritesSince(harness, 0)).toEqual([]);

    await press("PagerDuty", "Disconnect for Acme");
    expect(
      within(await screen.findByRole("dialog")).getByText(
        "Disconnect PagerDuty?",
      ),
    ).toBeTruthy();
    expect(authnWritesSince(harness, 0)).toEqual([]);
  });

  it.each(DISCONNECT_PRESSES)(
    "sends one request when the question's Disconnect for $disconnect is pressed twice before it redraws",
    async ({ row, mount }) => {
      const harness = mount(Promise.resolve());

      render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
      await offersDisconnect(row);
      await settled(harness);
      await press(row, disconnectEntry(row));
      const confirm = within(screen.getByRole("dialog")).getByRole("button", {
        name: "Disconnect",
      });

      await holdingNotifications(async () => {
        await act(async () => {
          fireEvent.click(confirm);
          fireEvent.click(confirm);
          await Promise.resolve();
        });
      });
      await waitForOffer(() =>
        expect(offeredBy(connectorNamed(row))).toEqual(["Connect"]),
      );
      await settled(harness);

      expect(authnWritesSince(harness, 0).map(({ method }) => method)).toEqual([
        "POST",
      ]);
    },
  );

  it("rereads the services when its stamp names a removed server, then disconnects with the fresh stamp", async () => {
    const stale = connectedEvents("pagerduty");
    const fresh = stale.actionSnapshot;
    let removedElsewhere = false;
    const harness = mountEnvPage({
      servers: () => [],
      hostServers: [],
      revision: () => "1",
      mcpServers: () => ({ servers: [] }),
      services: () => ({
        connectors: [
          {
            catalogueId: "pagerduty",
            tools: null,
            events: stale.events,
            actionSnapshot: removedElsewhere
              ? fresh
              : {
                  tools: connectedToolsService(
                    "pagerduty",
                    SELECTED_TOOLS_SERVER_ID,
                  ).actionSnapshot.tools,
                  install: fresh.install,
                },
          },
        ],
      }),
    });
    harness.cloudResponses.set(`POST ${PAGERDUTY_DISCONNECT_PATH}`, () => ({
      status: 200,
      text: JSON.stringify({ status: "disconnected" }),
    }));

    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
    await offersDisconnect("PagerDuty");
    await settled(harness);
    removedElsewhere = true;
    await press("PagerDuty", "Disconnect for Acme");

    expect(
      await screen.findByText("Couldn't disconnect. Try again."),
    ).toBeTruthy();
    await settled(harness);
    expect(authnWritesSince(harness, 0)).toEqual([]);

    await press("PagerDuty", "Disconnect for Acme");
    confirmDisconnect();
    await waitFor(() => expect(authnWritesSince(harness, 0)).toHaveLength(1));
    await settled(harness);

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(authnWritesSince(harness, 0)).toEqual([
      {
        method: "POST",
        path: PAGERDUTY_DISCONNECT_PATH,
        body: { actionSnapshot: fresh },
      },
    ]);
  });

  it.each([
    {
      confirm: "Disconnect",
      row: "Square",
      opens: "Disconnect for Acme",
      mount: () =>
        mountRemovableService({
          id: "square",
          server: pastedTokenServer,
          events: null,
          answered: Promise.resolve(),
        }).harness,
    },
    {
      confirm: "Remove server",
      row: CUSTOM_NAME,
      opens: "Remove",
      mount: mountHandAdded,
    },
  ])(
    "sends one DELETE when $confirm on $row's confirm is pressed twice before it redraws",
    async ({ confirm, row, opens, mount }) => {
      const harness = mount();

      render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
      await press(row, opens);
      const button = within(await screen.findByRole("dialog")).getByRole(
        "button",
        { name: confirm },
      );
      await waitFor(() => expect(button).toHaveProperty("disabled", false));
      await settled(harness);

      await holdingNotifications(async () => {
        await act(async () => {
          fireEvent.click(button);
          fireEvent.click(button);
          await Promise.resolve();
        });
      });
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await settled(harness);

      expect(
        authnWritesSince(harness, 0).map(({ method, path }) => [method, path]),
      ).toEqual([
        ["DELETE", `${MCP_SERVERS_PATH}/${SELECTED_TOOLS_SERVER_ID}`],
      ]);
    },
  );
});
