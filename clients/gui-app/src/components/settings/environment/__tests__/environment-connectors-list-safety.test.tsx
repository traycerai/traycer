import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CONNECTOR_LIST_SERVICES } from "@traycer/protocol/environment/connector-list";
import type { EnvironmentMcpServerDeclaration } from "@traycer/protocol/host/environment/configuration-contracts";
import { ConfigurationSourceContext } from "@/components/settings/environment/configuration-source";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { SELECTED_TOOLS_SERVER_ID } from "./environment-connectors-support";
import {
  connectedOAuthAuthnServer,
  mountEnvPage,
  press,
  rereadServices,
  serverDeclaration,
  settled,
  startedOAuthAuthnServer,
  catalogueEntryById,
} from "./environment-connectors-plain-row-support";
import {
  connectorNamed,
  connectorsNamed,
  isTile,
  listedConnectors,
  menuOf,
  offeredBy,
  standingOf,
  waitForOffer,
} from "./connector-list-test-support";
import { authnWritesSince } from "./environment-mcp-servers-test-support";
import { declaredServer } from "./mcp-skills-test-support";
import { poolSource } from "./team-configuration-test-support";

/** Made up, and joined so the secret scan doesn't take it for a real one. */
const KEY = ["sk", "acme", "83hd72ks91"].join("-");
const HIDDEN = `••••${KEY.slice(-4)}`;
const OTHER_ID = "44444444-4444-4444-8444-444444444444";

function mountServers(options: {
  readonly declarations: readonly EnvironmentMcpServerDeclaration[];
  readonly answer: (declaration: EnvironmentMcpServerDeclaration) => unknown;
  readonly services: () => readonly unknown[];
  readonly role: "editor" | "viewer";
}) {
  const harness = mountEnvPage({
    servers: () => [...options.declarations],
    hostServers: [],
    revision: () => "1",
    mcpServers: () => ({
      servers: options.declarations.map(options.answer),
    }),
    services: () => ({ connectors: options.services() }),
  });
  render(
    <ConfigurationSourceContext.Provider value={poolSource(options.role)}>
      <EnvironmentMcpServersPage />
    </ConfigurationSourceContext.Provider>,
    { wrapper: harness.Wrapper },
  );
  return harness;
}

function search(term: string): void {
  fireEvent.change(
    screen.getByRole("searchbox", { name: "Search connectors" }),
    { target: { value: term } },
  );
}

/** Text, labels and titles alike. */
function expectKeyNowhere(): void {
  expect(document.body.innerHTML).not.toContain(KEY);
}

/** A tools sign-in that the services read names `serverId` for. */
function connectedService(catalogueId: string, serverId: string | null) {
  return {
    catalogueId,
    tools: {
      status: serverId === null ? "disconnected" : "connected",
      serverId,
    },
    events: null,
    actionSnapshot:
      serverId === null
        ? { tools: null, install: null }
        : {
            tools: { serverId, updatedAt: "2026-12-12T08:30:00.000Z" },
            install: null,
          },
  };
}

describe("A key in a connector's address", () => {
  const command = declaredServer({
    serverId: SELECTED_TOOLS_SERVER_ID,
    name: "acme-tools",
    transport: "stdio",
    url: null,
    command: "npx",
    args: ["-y", "acme-mcp", "--api-key", KEY],
  });

  it.each(["viewer", "editor"] as const)(
    "is hidden in a command's row, menu and questions, and search can't try it out, for a %s",
    async (role) => {
      mountServers({
        declarations: [command],
        answer: connectedOAuthAuthnServer,
        services: () => [],
        role,
      });
      const row = await waitFor(() => connectorNamed("acme-tools"));
      expect(standingOf(row)).toContain(HIDDEN);
      expectKeyNowhere();

      if (role === "editor") {
        await waitForOffer(() =>
          expect(offeredBy(row)).toContain("Disconnect for Acme"),
        );
        for (const question of ["Remove", "Disconnect for Acme"]) {
          await press("acme-tools", question);
          const dialog = await screen.findByRole("dialog");
          expectKeyNowhere();
          fireEvent.click(
            within(dialog).getByRole("button", { name: "Cancel" }),
          );
          await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        }
        fireEvent.keyDown(
          within(row).getByRole("button", { name: "More for acme-tools" }),
          { key: "Enter" },
        );
        expect(screen.getAllByRole("menuitem").length).toBeGreaterThan(0);
        expectKeyNowhere();
        fireEvent.keyDown(screen.getAllByRole("menuitem")[0], {
          key: "Escape",
        });
      }

      search(KEY);
      expect(screen.queryAllByRole("listitem")).toEqual([]);
      search("acme-mcp");
      expect(listedConnectors().rows).toEqual(["acme-tools"]);
    },
  );

  it.each([
    {
      line: "a connector's own row",
      url: `https://tools.acme.example/mcp/${KEY}`,
      row: "acme-tools",
      host: "tools.acme.example",
    },
    {
      line: "GitHub's menu",
      url: `https://api.githubcopilot.com/mcp/${KEY}`,
      row: "GitHub",
      host: null,
    },
  ])(
    "never shows the private path of an address in $line",
    async ({ url, row, host }) => {
      const server = serverDeclaration(
        SELECTED_TOOLS_SERVER_ID,
        "acme-tools",
        url,
        null,
      );
      mountServers({
        declarations: [server],
        answer: startedOAuthAuthnServer,
        services: () => [],
        role: "editor",
      });
      await waitFor(() => expect(connectorNamed(row)).toBeTruthy());
      if (host === null) {
        expect(connectorNamed(row).textContent).not.toContain("acme-tools");
        expect(connectorNamed(row).textContent).not.toContain(
          "api.githubcopilot.com",
        );
      } else {
        expect(connectorNamed(row).textContent).toContain("acme-tools");
        expect(connectorNamed(row).textContent).toContain(host);
      }
      expectKeyNowhere();

      search(KEY);
      expect(screen.queryAllByRole("listitem")).toEqual([]);
      search("acme-tools");
      expect(listedConnectors().rows).toEqual([row]);
    },
  );
});

describe("The list", () => {
  it("lists connected services first in the list's order, keeps a service this app doesn't know after them, and searches both parts", async () => {
    const known = CONNECTOR_LIST_SERVICES.filter(
      ({ id }) => id === "notion" || id === "linear",
    );
    const unknownId = OTHER_ID;
    const declarations = [
      serverDeclaration(
        unknownId,
        "newthing",
        "https://mcp.newthing.example/mcp",
        { key: "newthing", revision: 1, toolToggles: {}, offFor: [] },
      ),
      ...known
        .toReversed()
        .map(({ id }, index) =>
          serverDeclaration(
            `${index + 1}1111111-1111-4111-8111-111111111111`,
            id,
            catalogueEntryById(id).url,
            { key: id, revision: 1, toolToggles: {}, offFor: [] },
          ),
        ),
    ];
    const serverIdOf = (name: string) =>
      declarations.find((server) => server.name === name)?.serverId ?? null;
    mountServers({
      declarations,
      answer: connectedOAuthAuthnServer,
      services: () => [
        connectedService("newthing", unknownId),
        ...known
          .toReversed()
          .map(({ id }) => connectedService(id, serverIdOf(id))),
        connectedService("slack", null),
        connectedService("sentry", null),
      ],
      role: "editor",
    });

    const rows = [...known.map(({ name }) => name), "newthing"];
    await waitFor(() => expect(listedConnectors().rows).toEqual(rows));
    await waitForOffer(() =>
      expect(offeredBy(connectorNamed("newthing"))).toEqual([
        "Edit",
        "Tools",
        "Turn off",
        "Remove",
        "Disconnect for Acme",
      ]),
    );
    expect(listedConnectors().tiles).toContain("Slack");
    const yours = screen.getByText("Your connectors", { exact: false });
    const add = screen.getByText("Add a connector", { exact: false });
    expect(
      yours.compareDocumentPosition(add) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    // "n" is in "Linear", a row, and in "Sentry", a tile.
    search("n");
    expect(listedConnectors().rows).toContain("Linear");
    expect(listedConnectors().tiles).toContain("Sentry");
  });
});

/** A server signed in with a pasted token: its Disconnect removes it. */
function pastedTokenServer(declaration: EnvironmentMcpServerDeclaration) {
  return {
    ...startedOAuthAuthnServer(declaration),
    status: "CONNECTED",
    authType: "PAT" as const,
    credentials: {
      pat: { present: true, secretId: null },
      customHeaders: { present: false, secretId: null },
      oauth: { present: false },
    },
  };
}

describe("A question about a connector whose two reads stop agreeing", () => {
  it.each([
    {
      asking: "Remove",
      question: "Remove",
      catalogueId: "linear",
      name: "work-linear",
      row: "work-linear",
      answer: connectedOAuthAuthnServer,
      // Another server is the service's, so this row stays where it stands.
      beside: true,
    },
    {
      asking: "a Disconnect that removes the server",
      question: "Disconnect for Acme",
      catalogueId: "square",
      name: "square",
      row: "Square",
      answer: pastedTokenServer,
      beside: false,
    },
    {
      asking: "a Disconnect of a browser sign-in",
      question: "Disconnect for Acme",
      catalogueId: "notion",
      name: "notion",
      row: "Notion",
      answer: connectedOAuthAuthnServer,
      beside: false,
    },
  ])(
    "closes the question of $asking and sends nothing",
    async ({ question, catalogueId, name, row, answer, beside }) => {
      const server = serverDeclaration(
        SELECTED_TOOLS_SERVER_ID,
        name,
        catalogueEntryById(catalogueId).url,
        { key: name, revision: 1, toolToggles: {}, offFor: [] },
      );
      const serviceServer = beside
        ? serverDeclaration(
            OTHER_ID,
            catalogueId,
            catalogueEntryById(catalogueId).url,
            { key: catalogueId, revision: 1, toolToggles: {}, offFor: [] },
          )
        : server;
      let agree = true;
      const harness = mountServers({
        declarations: beside ? [server, serviceServer] : [server],
        answer,
        services: () => [
          connectedService(catalogueId, agree ? serviceServer.serverId : null),
        ],
        role: "editor",
      });
      await waitForOffer(() =>
        expect(offeredBy(connectorNamed(row))).toContain(question),
      );
      await settled(harness);
      await press(row, question);
      await screen.findByRole("dialog");

      agree = false;
      await rereadServices(harness);
      await settled(harness);

      expect(screen.queryByRole("dialog")).toBeNull();
      // Square's own tile can stand beside its server's row by then.
      const [standing] = connectorsNamed(row).filter((item) => !isTile(item));
      expect(menuOf(standing)).toEqual(["Tools"]);

      agree = true;
      await rereadServices(harness);
      await settled(harness);
      expect(screen.queryByRole("dialog")).toBeNull();
      await waitForOffer(() =>
        expect(offeredBy(connectorNamed(row))).toContain(question),
      );
      expect(authnWritesSince(harness, 0)).toEqual([]);
    },
  );
});
