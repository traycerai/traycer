import {
  authnWritesSince,
  openConnectorAuthorization,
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
import { SPINNER } from "./environment-connectors-github-test-support";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { ConfigurationSourceContext } from "@/components/settings/environment/configuration-source";
import type { EnvironmentMcpServerDeclaration } from "@traycer/protocol/host/environment/configuration-contracts";
import {
  MCP_SERVERS_PATH,
  SELECTED_TOOLS_SERVER_ID,
  confirmDisconnect,
} from "./environment-connectors-support";
import { poolSource } from "./team-configuration-test-support";
import { mountConnectorReturns } from "./connector-return-runtime-test-support";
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
  waitForOffer,
  standingOf,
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
  buttonIn,
  moreOf,
  disconnectEntry,
  offersDisconnect,
} from "./environment-connectors-plain-row-fixtures";

const ITEMS_PATH = "/api/v3/environments/env-a/items/mcp_server";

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

/** Whether the "⋯" takes a press, and whether it shows progress. */
function menuProgress(more: HTMLElement) {
  return {
    held: more.getAttribute("aria-disabled") === "true",
    spinner: more.querySelector(SPINNER) !== null,
  };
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

/** A signed-in service that is switched off until Turn on answers after `answered`. */
function mountSwitchedOff(options: {
  readonly id: string;
  readonly server: (declaration: EnvironmentMcpServerDeclaration) => unknown;
  readonly events: unknown;
  readonly answered: Promise<void>;
}) {
  const { id } = options;
  const entry = catalogueEntryById(id);
  let declaration = serverDeclaration(
    SELECTED_TOOLS_SERVER_ID,
    id,
    entry.url,
    null,
  );
  const harness = mountEnvPage({
    servers: () => [declaration],
    hostServers: [],
    revision: () => "1",
    mcpServers: () => ({ servers: [options.server(declaration)] }),
    services: () => ({
      connectors: [
        {
          ...connectedToolsService(id, SELECTED_TOOLS_SERVER_ID),
          events: options.events,
        },
      ],
    }),
  });
  harness.cloudResponses.set(`PUT ${ITEMS_PATH}`, async () => {
    await options.answered;
    declaration = serverDeclaration(SELECTED_TOOLS_SERVER_ID, id, entry.url, {
      key: id,
      revision: 1,
      toolToggles: {},
      offFor: [],
    });
    return {
      status: 200,
      text: JSON.stringify({ item: null, replayed: false, revision: 1 }),
    };
  });
  return harness;
}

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

/** A button's label, whether it takes a press, and whether it shows progress. */
function progressOf(button: HTMLElement) {
  return {
    label: button.textContent,
    disabled: button.hasAttribute("disabled"),
    spinner: button.querySelector(SPINNER) !== null,
  };
}

describe("Connected catalogue rows", () => {
  it.each([
    {
      signIn: "a browser sign-in",
      id: "notion",
      server: connectedOAuthAuthnServer,
    },
    { signIn: "a pasted token", id: "square", server: pastedTokenServer },
  ])(
    "keeps a switched-off service holding $signIn under Connected, and writes nothing until Turn on",
    async ({ id, server }) => {
      const entry = catalogueEntryById(id);
      const off = serverDeclaration(
        SELECTED_TOOLS_SERVER_ID,
        id,
        entry.url,
        null,
      );
      let declaration = off;
      const harness = mountEnvPage({
        servers: () => [declaration],
        hostServers: [],
        revision: () => "1",
        mcpServers: () => ({ servers: [server(declaration)] }),
        services: () => ({
          connectors: [connectedToolsService(id, SELECTED_TOOLS_SERVER_ID)],
        }),
      });
      harness.cloudResponses.set(`PUT ${ITEMS_PATH}`, () => {
        declaration = serverDeclaration(
          SELECTED_TOOLS_SERVER_ID,
          id,
          entry.url,
          { key: id, revision: 1, toolToggles: {}, offFor: [] },
        );
        return {
          status: 200,
          text: JSON.stringify({ item: null, replayed: false, revision: 1 }),
        };
      });
      const { runtime } = await mountConnectorReturns(harness, {});

      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      await waitForOffer(() => {
        const row = connectorNamed(entry.name);
        expect(isTile(row)).toBe(false);
        expect(offeredBy(row)).toEqual([
          `Turn on ${entry.name}`,
          "Tools",
          "Disconnect",
        ]);
      });
      await settled(harness);
      expect(authnWritesSince(harness, 0)).toEqual([]);

      await press(entry.name, `Turn on ${entry.name}`);
      await waitForOffer(() =>
        expect(offeredBy(connectorNamed(entry.name))).toEqual([
          "Tools",
          "Disconnect",
        ]),
      );
      await settled(harness);
      expect(authnWritesSince(harness, 0)).toEqual([
        {
          method: "PUT",
          path: ITEMS_PATH,
          body: {
            key: id,
            os: null,
            value: {
              mcpServerId: SELECTED_TOOLS_SERVER_ID,
              toolToggles: {},
            },
            revision: null,
            upload: null,
          },
        },
      ]);
      expect(runtime.opened).toEqual([]);
      expect(openConnectorAuthorization).not.toHaveBeenCalled();
    },
  );

  it.each([
    {
      holding: "a pasted token",
      id: "square",
      server: pastedTokenServer,
      events: null,
      actions: ["Tools", "Disconnect"],
    },
    {
      holding: "no sign-in to make",
      id: "context7",
      server: noSignInServer,
      events: null,
      actions: ["Tools", "Disconnect"],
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

      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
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

  it.each([
    {
      failure: "is refused",
      answer: () => ({
        status: 409,
        text: JSON.stringify({ error: "refused", code: "in_use" }),
      }),
    },
    {
      failure: "gets no answer",
      answer: () => {
        throw new Error("offline");
      },
    },
  ])(
    "says it couldn't disconnect and keeps Square's row when removing its server $failure",
    async ({ answer }) => {
      const entry = catalogueEntryById("square");
      const declaration = serverDeclaration(
        SELECTED_TOOLS_SERVER_ID,
        "square",
        entry.url,
        { key: "square", revision: 1, toolToggles: {}, offFor: [] },
      );
      const harness = mountEnvPage({
        servers: () => [declaration],
        hostServers: [],
        revision: () => "1",
        mcpServers: () => ({ servers: [pastedTokenServer(declaration)] }),
        services: () => ({
          connectors: [
            connectedToolsService("square", SELECTED_TOOLS_SERVER_ID),
          ],
        }),
      });
      const serverPath = `${MCP_SERVERS_PATH}/${SELECTED_TOOLS_SERVER_ID}`;
      harness.cloudResponses.set(`DELETE ${serverPath}`, answer);

      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      await waitForOffer(() =>
        expect(offeredBy(connectorNamed(entry.name))).toEqual([
          "Tools",
          "Disconnect",
        ]),
      );
      await press(entry.name, "Disconnect");
      const confirm = within(await screen.findByRole("dialog")).getByRole(
        "button",
        { name: "Disconnect" },
      );
      await waitFor(() => expect(confirm).toHaveProperty("disabled", false));
      fireEvent.click(confirm);

      expect(
        await screen.findByText("Couldn't disconnect. Try again."),
      ).toBeTruthy();
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await settled(harness);
      await waitForOffer(() =>
        expect(offeredBy(connectorNamed(entry.name))).toEqual([
          "Tools",
          "Disconnect",
        ]),
      );
    },
  );

  it("offers Reconnect and Disconnect under Connected where Slack's events are connected with no tools server, and Disconnect ends the service", async () => {
    const service = slackServiceRow(null, true);
    const harness = mountEnvPage({
      servers: () => [],
      hostServers: [],
      revision: () => "1",
      mcpServers: () => ({ servers: [] }),
      services: () => ({ connectors: [service] }),
    });
    const answer = Promise.withResolvers<void>();
    harness.cloudResponses.set(`POST ${SLACK_DISCONNECT_PATH}`, async () => {
      await answer.promise;
      return {
        status: 200,
        text: JSON.stringify({ status: "disconnected" }),
      };
    });

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await waitForOffer(() =>
      expect(offeredBy(connectorNamed("Slack"))).toEqual([
        "Reconnect",
        "Disconnect for Acme",
      ]),
    );
    expect(isTile(connectorNamed("Slack"))).toBe(false);
    await press("Slack", "Disconnect for Acme");
    confirmDisconnect();
    await waitFor(() =>
      expect(menuProgress(moreOf("Slack"))).toEqual({
        held: true,
        spinner: true,
      }),
    );
    expect(progressOf(buttonIn("Slack", "Reconnect")).spinner).toBe(false);
    answer.resolve();
    await settled(harness);

    expect(authnWritesSince(harness, 0)).toEqual([
      {
        method: "POST",
        path: SLACK_DISCONNECT_PATH,
        body: { actionSnapshot: service.actionSnapshot },
      },
    ]);
  });

  it("gives a viewer none of the buttons an editor gets on connected, switched-off and partly connected services, and says which is off", async () => {
    const notionId = "11111111-1111-4111-8111-111111111111";
    const squareId = "22222222-2222-4222-8222-222222222222";
    const linearId = "33333333-3333-4333-8333-333333333333";
    const item = (key: string) => ({
      key,
      revision: 1,
      toolToggles: {},
      offFor: [],
    });
    const notion = serverDeclaration(
      notionId,
      "notion",
      catalogueEntryById("notion").url,
      item("notion"),
    );
    const square = serverDeclaration(
      squareId,
      "square",
      catalogueEntryById("square").url,
      null,
    );
    const linear = serverDeclaration(
      linearId,
      "linear",
      catalogueEntryById("linear").url,
      item("linear"),
    );
    const harness = mountEnvPage({
      servers: () => [notion, square, linear],
      hostServers: [],
      revision: () => "1",
      mcpServers: () => ({
        servers: [
          connectedOAuthAuthnServer(notion),
          pastedTokenServer(square),
          connectedOAuthAuthnServer(linear),
        ],
      }),
      services: () => ({
        connectors: [
          connectedToolsService("notion", notionId),
          connectedToolsService("square", squareId),
          {
            ...connectedToolsService("linear", linearId),
            events: { status: "disconnected", installs: [] },
          },
          slackServiceRow(null, true),
        ],
      }),
    });
    const page = (role: "editor" | "viewer") => (
      <ConfigurationSourceContext.Provider value={poolSource(role)}>
        <EnvironmentMcpServersPage />
      </ConfigurationSourceContext.Provider>
    );
    const offered = () =>
      ["Notion", "Square", "Linear", "Slack"].map((name) =>
        offeredBy(connectorNamed(name)),
      );

    const view = render(page("editor"), { wrapper: harness.Wrapper });
    const standings = () =>
      ["Notion", "Square", "Linear", "Slack"].map((name) =>
        standingOf(connectorNamed(name)),
      );
    await waitForOffer(() =>
      expect(offered()).toEqual([
        ["Tools", "Disconnect"],
        ["Turn on Square", "Tools", "Disconnect"],
        ["Reconnect", "Tools", "Disconnect for Acme"],
        ["Reconnect", "Disconnect for Acme"],
      ]),
    );
    const asEditor = standings();
    expect(asEditor).toEqual([
      "Connected",
      "Off",
      "Setup not finished",
      "Setup not finished",
    ]);

    view.rerender(page("viewer"));

    await waitForOffer(() =>
      expect(offered()).toEqual([["Tools"], ["Tools"], ["Tools"], []]),
    );
    expect(standings()).toEqual(asEditor);
  });

  it.each([
    {
      shape: "a server with the service's name",
      serverName: "pagerduty",
      toolsNamed: true,
      row: "PagerDuty",
      named: "PagerDuty",
    },
    {
      shape: "its own renamed server",
      serverName: "team-pager",
      toolsNamed: true,
      row: "team-pager",
      named: "team-pager",
    },
    {
      shape: "a server only its stamp names",
      serverName: "team-pager",
      toolsNamed: false,
      row: "PagerDuty",
      named: "PagerDuty",
    },
  ])(
    "asks before disconnecting a service with connected events and a pasted token on $shape",
    async ({ serverName, toolsNamed, row, named }) => {
      const { harness, service } = mountPastedPagerDuty({
        serverName,
        toolsNamed,
        answered: Promise.resolve(),
      });

      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      await press(row, disconnectEntry(row));
      const first = within(await screen.findByRole("dialog"));
      expect(first.getByText(`Disconnect ${named}?`)).toBeTruthy();
      expect(
        first.getByText(
          `Bots in Acme stop working with ${named} until it's connected again.`,
        ),
      ).toBeTruthy();
      fireEvent.click(first.getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await settled(harness);
      expect(authnWritesSince(harness, 0)).toEqual([]);

      await press(row, disconnectEntry(row));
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
          method: "POST",
          path: PAGERDUTY_DISCONNECT_PATH,
          body: { actionSnapshot: service.actionSnapshot },
        },
      ]);
    },
  );

  it.each([
    {
      signIn: "a browser sign-in",
      id: "notion",
      server: connectedOAuthAuthnServer,
      ends: "Disconnect",
    },
    {
      signIn: "a pasted token",
      id: "linear",
      server: pastedTokenServer,
      ends: "Disconnect for Acme",
    },
  ])(
    "says Connected in the row of $id, holding $signIn, only once it is switched on",
    async ({ id, server, ends }) => {
      const { name } = catalogueEntryById(id);
      const harness = mountSwitchedOff({
        id,
        server,
        events: null,
        answered: Promise.resolve(),
      });

      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      await waitForOffer(() =>
        expect(offeredBy(connectorNamed(name))).toEqual([
          `Turn on ${name}`,
          "Tools",
          ends,
        ]),
      );
      await settled(harness);
      expect(standingOf(connectorNamed(name))).toBe("Off");

      await press(name, `Turn on ${name}`);

      await waitFor(() =>
        expect(standingOf(connectorNamed(name))).toBe("Connected"),
      );
    },
  );

  it("sends one write when Turn on is pressed twice before the row redraws", async () => {
    const harness = mountSwitchedOff({
      id: "square",
      server: pastedTokenServer,
      events: null,
      answered: Promise.resolve(),
    });

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await waitFor(() =>
      expect(buttonIn("Square", "Turn on Square")).toHaveProperty(
        "disabled",
        false,
      ),
    );
    await settled(harness);
    const turnOn = buttonIn("Square", "Turn on Square");

    await holdingNotifications(async () => {
      await act(async () => {
        fireEvent.click(turnOn);
        fireEvent.click(turnOn);
        await Promise.resolve();
      });
    });
    await waitForOffer(() =>
      expect(offeredBy(connectorNamed("Square"))).toEqual([
        "Tools",
        "Disconnect",
      ]),
    );
    await settled(harness);

    expect(
      authnWritesSince(harness, 0).map(({ method, path }) => [method, path]),
    ).toEqual([["PUT", ITEMS_PATH]]);
  });

  it("lists a switched-off service under Connected with no Connect while its events are not connected", async () => {
    const harness = mountSwitchedOff({
      id: "linear",
      server: pastedTokenServer,
      events: { status: "disconnected", installs: [] },
      answered: Promise.resolve(),
    });

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

    await waitForOffer(() => {
      const row = connectorNamed("Linear");
      expect(isTile(row)).toBe(false);
      expect(offeredBy(row)).toEqual([
        "Turn on Linear",
        "Tools",
        "Disconnect for Acme",
      ]);
    });
    await settled(harness);
    expect(isTile(connectorNamed("Linear"))).toBe(false);
    expect(offeredBy(connectorNamed("Linear"))).toEqual([
      "Turn on Linear",
      "Tools",
      "Disconnect for Acme",
    ]);
  });

  it("hides Turn on at once, moves focus to the menu, and spins it until the switch settles", async () => {
    const answer = Promise.withResolvers<void>();
    const harness = mountSwitchedOff({
      id: "square",
      server: pastedTokenServer,
      events: null,
      answered: answer.promise,
    });

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await press("Square", "Turn on Square");
    await waitFor(() => expect(authnWritesSince(harness, 0)).toHaveLength(1));

    const more = moreOf("Square");
    await waitFor(() =>
      expect(menuProgress(more)).toEqual({
        held: true,
        spinner: true,
      }),
    );
    expect(
      within(connectorNamed("Square")).queryByRole("button", {
        name: "Turn on Square",
      }),
    ).toBeNull();
    expect(document.activeElement).toBe(more);
    answer.resolve();
    await settled(harness);
    await waitFor(() =>
      expect(menuProgress(moreOf("Square"))).toEqual({
        held: false,
        spinner: false,
      }),
    );
  });

  it.each(["Slack", "Notion", "Discord"])(
    "shows progress in %s's Disconnect alone while the other services' are disabled",
    async (pressed) => {
      const answer = Promise.withResolvers<void>();
      const harness = mountFourServices(answer.promise);
      const disconnects = () =>
        FOUR_SERVICES.map((name) => [name, menuProgress(moreOf(name))]);

      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      await waitForOffer(() =>
        expect(
          FOUR_SERVICES.map((name) => offeredBy(connectorNamed(name))),
        ).toEqual([
          ["Tools", "Disconnect for Acme"],
          ["Tools", "Disconnect"],
          ["Disconnect"],
          ["Disconnect"],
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
      await settled(harness);
      expect(document.querySelector(SPINNER)).toBeNull();
    },
  );

  it("shows progress in Disconnect while the confirmed removal is in flight", async () => {
    const answer = Promise.withResolvers<void>();
    const { harness } = mountRemovableService({
      id: "square",
      server: pastedTokenServer,
      events: null,
      answered: answer.promise,
    });

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await offersDisconnect("Square");
    // Held by reference: the open confirm hides the row from role queries.
    const more = moreOf("Square");
    await press("Square", "Disconnect");
    const confirm = within(await screen.findByRole("dialog")).getByRole(
      "button",
      { name: "Disconnect" },
    );
    await waitFor(() => expect(confirm).toHaveProperty("disabled", false));
    fireEvent.click(confirm);
    await waitFor(() => expect(authnWritesSince(harness, 0)).toHaveLength(1));

    await waitFor(() =>
      expect(menuProgress(more)).toEqual({ held: true, spinner: true }),
    );
    answer.resolve();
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

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await offersDisconnect("PagerDuty");
    await settled(harness);
    expect(screen.queryByText("Couldn't disconnect. Try again.")).toBeNull();
    listTheServer();
    await press("PagerDuty", "Disconnect");

    expect(
      await screen.findByText("Couldn't disconnect. Try again."),
    ).toBeTruthy();
    await settled(harness);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(authnWritesSince(harness, 0)).toEqual([]);

    await press("PagerDuty", "Disconnect");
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

      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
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

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await offersDisconnect("PagerDuty");
    await settled(harness);
    removedElsewhere = true;
    await press("PagerDuty", "Disconnect");

    expect(
      await screen.findByText("Couldn't disconnect. Try again."),
    ).toBeTruthy();
    await settled(harness);
    expect(authnWritesSince(harness, 0)).toEqual([]);

    await press("PagerDuty", "Disconnect");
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
      opens: "Disconnect",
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

      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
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
