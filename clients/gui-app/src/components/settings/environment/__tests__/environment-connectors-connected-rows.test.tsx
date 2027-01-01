import { withRouter } from "@/__tests__/connector-router";
import {
  ALL_METHODS,
  handlers,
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
import {
  SPINNER,
  menuProgress,
} from "./environment-connectors-github-test-support";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { ConfigurationSourceContext } from "@/components/settings/environment/configuration-source";
import type { EnvironmentMcpServerDeclaration } from "@traycer/protocol/host/environment/configuration-contracts";
import {
  CONNECTOR_SERVICES_PATH,
  MCP_SERVERS_PATH,
  SELECTED_TOOLS_SERVER_ID,
  confirmDisconnect,
} from "./environment-connectors-support";
import { negotiateMethods } from "./mcp-skills-test-support";
import {
  authnAnswer,
  mountSignedInTeamPage,
  poolSource,
} from "./team-configuration-test-support";
import { mountConnectorReturns } from "./connector-return-runtime-test-support";
import {
  catalogueEntryById,
  connectedOAuthAuthnServer,
  mountEnvPage,
  press,
  serverDeclaration,
  settled,
  slackServiceRow,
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
  mountPastedPagerDuty,
  buttonIn,
  moreOf,
  disconnectEntry,
} from "./environment-connectors-plain-row-fixtures";

const ITEMS_PATH = "/api/v3/environments/env-a/items/mcp_server";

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

/** A button's label, whether it takes a press, and whether it shows progress. */
function progressOf(button: HTMLElement) {
  return {
    label: button.textContent,
    disabled: button.hasAttribute("disabled"),
    spinner: button.querySelector(SPINNER) !== null,
  };
}

describe("Connected catalogue rows", () => {
  it.each(["no computer", "no provider"])(
    "shows no tools for a connected service when %s can list them",
    async (missing) => {
      const { name, url } = catalogueEntryById("notion");
      const server = serverDeclaration(
        SELECTED_TOOLS_SERVER_ID,
        "notion",
        url,
        {
          key: "notion",
          revision: 1,
          toolToggles: {},
          offFor: [],
        },
      );
      negotiateMethods(ALL_METHODS);
      const harness = mountSignedInTeamPage(poolSource("editor"), {
        ...handlers({
          servers: () => [server],
          hostServers: [],
          providers: missing === "no provider" ? [] : ["codex"],
        }),
        ...(missing === "no computer"
          ? { "environment.host.list": () => ({ hosts: [] }) }
          : {}),
      });
      harness.cloudResponses.set(`GET ${MCP_SERVERS_PATH}`, () =>
        authnAnswer(200, { servers: [connectedOAuthAuthnServer(server)] }),
      );
      harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () =>
        authnAnswer(200, {
          connectors: [connectedToolsService("notion", server.serverId)],
        }),
      );
      render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
      await waitForOffer(() =>
        expect(standingOf(connectorNamed(name))).toBe("Connected"),
      );
      await settled(harness);
      await press(name, "Tools");
      await settled(harness);
      const panel = within(screen.getByRole("group", { name: "Tools" }));
      expect(standingOf(connectorNamed(name))).toBe("Connected");
      expect(harness.paramsOf("providers.list").length > 0).toBe(
        missing === "no provider",
      );
      expect(panel.queryByText("Not connected")).toBeNull();
      expect(panel.getByText("No tools listed yet")).toBeTruthy();
    },
  );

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

      render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
      await waitForOffer(() => {
        const row = connectorNamed(entry.name);
        expect(isTile(row)).toBe(false);
        expect(offeredBy(row)).toEqual([
          `Turn on ${entry.name}`,
          "Tools",
          "Disconnect for Acme",
        ]);
      });
      await settled(harness);
      expect(authnWritesSince(harness, 0)).toEqual([]);

      await press(entry.name, `Turn on ${entry.name}`);
      await waitForOffer(() =>
        expect(offeredBy(connectorNamed(entry.name))).toEqual([
          "Tools",
          "Disconnect for Acme",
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

      render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
      await waitForOffer(() =>
        expect(offeredBy(connectorNamed(entry.name))).toEqual([
          "Tools",
          "Disconnect for Acme",
        ]),
      );
      await press(entry.name, "Disconnect for Acme");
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
          "Disconnect for Acme",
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

    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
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

    const view = render(page("editor"), { wrapper: withRouter(harness) });
    const standings = () =>
      ["Notion", "Square", "Linear", "Slack"].map((name) =>
        standingOf(connectorNamed(name)),
      );
    await waitForOffer(() =>
      expect(offered()).toEqual([
        ["Tools", "Disconnect for Acme"],
        ["Turn on Square", "Tools", "Disconnect for Acme"],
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

      render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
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
      ends: "Disconnect for Acme",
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

      render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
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

    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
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
        "Disconnect for Acme",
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

    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });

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

    render(<EnvironmentMcpServersPage />, { wrapper: withRouter(harness) });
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
});
