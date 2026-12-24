import {
  connectorHandOver,
  ALL_METHODS,
  OWNED_MCP_SECRET,
  EXTERNAL_MCP_SECRET,
  handlers,
  oauthAuthnServer,
  authnWritesSince,
} from "./environment-mcp-servers-test-support";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { describe, expect, it } from "vitest";
import { CONNECTOR_CATALOGUE } from "@traycer/protocol/environment/connector-catalogue";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { declaredServer, negotiateMethods } from "./mcp-skills-test-support";
import { authnMcpServer } from "./team-environment-cloud-handlers";
import {
  controlTeamSignIn,
  mountSignedInTeamPage,
  poolSource,
  type TeamPageHarness,
} from "./team-configuration-test-support";
import {
  SELECTED_TOOLS_SERVER_ID,
  CONNECTOR_SERVICES_PATH,
  EMPTY_ACTION_SNAPSHOT,
  confirmDisconnect,
  BASE,
  requestIndex,
  postPaths,
} from "./environment-connectors-support";
import {
  WIRE_LAUNCH_NONCE,
  connectorReturnSteps,
  mountConnectorReturns,
  wireRefusal,
  type ConnectorReturnWireOptions,
} from "./connector-return-runtime-test-support";
import {
  choose,
  connectorNamed,
  expectTile,
  isTile,
  offeredBy,
  standingOf,
  waitForOffer,
} from "./connector-list-test-support";
import { press } from "./environment-connectors-plain-row-support";

/** Waits for the row of a connector someone added to offer Remove. */
async function offersRemove(name: string): Promise<void> {
  await waitForOffer(() =>
    expect(offeredBy(connectorNamed(name))).toContain("Remove"),
  );
}
const BROWSER_SIGN_IN_UNAVAILABLE =
  "Browser sign-in is unavailable for this connector. Use an access token if the service supports it.";
const REVISION_CONFLICT_LINE =
  "The connector changed while you were connecting";
const NO_BROWSER_LOGIN_LINE = "Asana has no browser login. Use an API key";
const CREATED_ACTION_SNAPSHOT = {
  tools: {
    serverId: SELECTED_TOOLS_SERVER_ID,
    updatedAt: "2026-12-12T08:31:00.000Z",
  },
  install: null,
} as const;

function disconnectedToolsServiceAnswer(catalogueId: string) {
  return {
    connectors: [
      {
        catalogueId,
        tools: { status: "disconnected", serverId: null },
        events: null,
        actionSnapshot: EMPTY_ACTION_SNAPSHOT,
      },
    ],
  } as const;
}

function exposeDisconnectedToolsService(
  harness: TeamPageHarness,
  catalogueId: string,
): void {
  harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
    status: 200,
    text: JSON.stringify(disconnectedToolsServiceAnswer(catalogueId)),
  }));
}

type ListMode = "open" | "held" | "recovered" | "failing";

/** How the failed-list variant answers every MCP list read, and when. */
interface ListControl {
  mode: ListMode;
  readonly held: PromiseWithResolvers<void>;
}

/**
 * The failed-list variant after the refusal: the page keeps its rows while
 * every list read is held, then reads the gate, recovers on Retry, and a later
 * failing read must not bring the fallback guidance back.
 */
async function expectFailedListGateThenRecovery(
  harness: TeamPageHarness,
  list: ListControl,
): Promise<void> {
  try {
    await screen.findByText("Linear", { exact: true });
  } finally {
    list.held.resolve();
  }
  expect(
    await screen.findByText(/Couldn't read .*MCP servers\./u),
  ).toBeTruthy();
  expect(await screen.findByRole("button", { name: "Retry" })).toBeTruthy();
  // With no row read, the refusal is the page's own line.
  expect(screen.getAllByText(NO_BROWSER_LOGIN_LINE)).toHaveLength(1);

  list.mode = "recovered";
  await userEvent.click(screen.getByRole("button", { name: "Retry" }));
  await screen.findByText("Linear", { exact: true });
  await waitFor(() =>
    expect(screen.queryByText(/Couldn't read .*MCP servers\./u)).toBeNull(),
  );
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
  // The failed press still owns its row: one guidance line, inside Asana's.
  expect(
    within(connectorNamed("Asana")).getByText(NO_BROWSER_LOGIN_LINE),
  ).toBeTruthy();
  expect(screen.getAllByText(NO_BROWSER_LOGIN_LINE)).toHaveLength(1);

  list.mode = "failing";
  await act(async () => {
    await harness.queryClient.invalidateQueries({
      predicate: (query) =>
        query.queryKey.includes("environment.configuration.mcpServers.list"),
    });
  });
  expect(
    await screen.findByText(/Couldn't read .*MCP servers\./u),
  ).toBeTruthy();
  expect(await screen.findByRole("button", { name: "Retry" })).toBeTruthy();
  expect(screen.queryByText(NO_BROWSER_LOGIN_LINE)).toBeNull();
}

describe("Connector sign-in", () => {
  it("keeps a query-bearing custom URL separate and suffixes a colliding native name", async () => {
    negotiateMethods(ALL_METHODS);
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === "notion",
    );
    if (entry === undefined)
      throw new Error("Notion is missing from the catalogue.");
    const custom = declaredServer({
      serverId: "srv-custom-query",
      name: entry.id,
      url: `${entry.url}?tenant=custom`,
    });
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [custom], hostServers: [] }),
    );
    const createdId = "660e8400-e29b-41d4-a716-446655440001";
    let createdCatalogue = false;
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
      status: 200,
      text: JSON.stringify({
        connectors: [
          {
            catalogueId: "notion",
            tools: {
              status: "disconnected",
              serverId: createdCatalogue ? createdId : null,
            },
            events: null,
            actionSnapshot: createdCatalogue
              ? {
                  tools: {
                    serverId: createdId,
                    updatedAt: "2026-12-12T08:31:00.000Z",
                  },
                  install: null,
                }
              : EMPTY_ACTION_SNAPSHOT,
          },
        ],
      }),
    }));
    harness.cloudResponses.set(`GET ${BASE}/mcp-servers`, () => ({
      status: 200,
      text: JSON.stringify({
        servers: createdCatalogue
          ? [
              authnMcpServer(custom),
              oauthAuthnServer(created, "DISCONNECTED", false),
            ]
          : [authnMcpServer(custom)],
      }),
    }));
    let createBody: unknown;
    const created = declaredServer({
      serverId: createdId,
      name: `${entry.id}-2`,
      url: entry.url,
      credential: {
        kind: "oauth",
        secretId: null,
        secretName: null,
        owned: false,
      },
    });
    harness.cloudResponses.set(`POST ${BASE}/mcp-servers`, (request) => {
      createBody = request.body;
      createdCatalogue = true;
      return {
        status: 201,
        text: JSON.stringify({
          server: oauthAuthnServer(created, "DISCONNECTED", false),
        }),
      };
    });
    const { wire, runtime } = await mountConnectorReturns(harness, {});

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await waitFor(() => expectTile("Notion"));
    const requestStart = harness.cloudRequests.length;
    await press("Notion", "Connect");

    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    expect(createBody).toMatchObject({
      name: `${entry.id}-2`,
      catalogueId: entry.id,
      url: entry.url,
      actionSnapshot: EMPTY_ACTION_SNAPSHOT,
    });
    // The capability read comes before the server is created.
    expect(
      requestIndex(harness, "GET", `${BASE}/connector-returns/capabilities`),
    ).toBeGreaterThanOrEqual(requestStart);
    expect(
      requestIndex(harness, "GET", `${BASE}/connector-returns/capabilities`),
    ).toBeLessThan(requestIndex(harness, "POST", `${BASE}/mcp-servers`));
    expect(wire.prepares().at(0)?.body).toMatchObject({
      purpose: "tools",
      selection: {
        catalogueId: "notion",
        part: "tools",
        serverId: createdId,
        actionSnapshot: {
          tools: { serverId: createdId, updatedAt: "2026-12-12T08:31:00.000Z" },
          install: null,
        },
      },
    });
    expect(postPaths(harness)).toEqual([
      `${BASE}/mcp-servers`,
      `${BASE}/connector-returns/mcp/prepare`,
      `${BASE}/connector-returns/mcp/start`,
    ]);
  });

  it("matches an existing connector by URL host case and trailing slash", async () => {
    negotiateMethods(ALL_METHODS);
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === "notion",
    );
    if (entry === undefined)
      throw new Error("Notion is missing from the catalogue.");
    const parsedUrl = new URL(entry.url);
    const existingUrl = entry.url
      .replace(parsedUrl.hostname, parsedUrl.hostname.toUpperCase())
      .replace(/\/+$/u, "");
    const declaration = declaredServer({
      serverId: "srv-existing-notion",
      name: "Work Notion gateway",
      url: existingUrl,
      credential: {
        kind: "oauth",
        secretId: null,
        secretName: null,
        owned: false,
      },
    });
    const suffixedDeclaration = declaredServer({
      serverId: "srv-existing-notion-2",
      name: `${entry.id}-2`,
      url: existingUrl,
      credential: {
        kind: "oauth",
        secretId: null,
        secretName: null,
        owned: false,
      },
    });
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({
        servers: () => [declaration, suffixedDeclaration],
        hostServers: [],
      }),
    );
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/mcp-servers",
      () => ({
        status: 200,
        text: JSON.stringify({
          servers: [
            oauthAuthnServer(declaration, "CONNECTED", true),
            oauthAuthnServer(suffixedDeclaration, "CONNECTED", true),
          ],
        }),
      }),
    );
    harness.cloudResponses.set(
      "POST /api/v3/environments/env-a/mcp-servers/srv-existing-notion/disconnect",
      () => ({
        status: 200,
        text: JSON.stringify({
          server: oauthAuthnServer(declaration, "DISCONNECTED", false),
        }),
      }),
    );

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

    const rows = await screen.findAllByRole("listitem");
    const customRow = rows.find((row) =>
      row.textContent.includes("Work Notion gateway"),
    );
    if (customRow === undefined)
      throw new Error("Custom Notion connector was not rendered.");
    const suffixedRow = rows.find((row) =>
      row.textContent.includes("Notion 2"),
    );
    if (suffixedRow === undefined)
      throw new Error("Suffixed Notion connector was not labeled.");
    expect(offeredBy(customRow)).toContain("Disconnect");
    expect(offeredBy(suffixedRow)).toContain("Disconnect");
    expect(
      rows.filter(
        (row) =>
          row.textContent.includes(entry.name) &&
          within(row).queryByRole("button", { name: "Connect" }) !== null,
      ),
    ).toHaveLength(0);
    choose(customRow, "Disconnect");
    confirmDisconnect();
    await waitFor(() => {
      expect(
        harness.cloudRequests.some(
          (request) =>
            request.method === "POST" &&
            new URL(request.url).pathname ===
              "/api/v3/environments/env-a/mcp-servers/srv-existing-notion/disconnect",
        ),
      ).toBe(true);
      expect(
        harness.paramsOf("environment.configuration.items.delete"),
      ).toEqual([]);
    });
  });

  it("offers Connect and Remove, and no Disconnect, on a legacy OAuth row without a relay PAT", async () => {
    negotiateMethods(ALL_METHODS);
    const declaration = declaredServer({
      serverId: "srv-legacy-oauth",
      name: "Legacy Notion",
      url: "https://mcp.notion.com/mcp",
      credential: {
        kind: "oauth",
        secretId: null,
        secretName: null,
        owned: false,
      },
    });
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [declaration], hostServers: [] }),
    );
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/mcp-servers",
      () => ({
        status: 200,
        text: JSON.stringify({
          servers: [oauthAuthnServer(declaration, "CONNECTED", false)],
        }),
      }),
    );

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

    await offersRemove("Legacy Notion");
    const row = connectorNamed("Legacy Notion");
    expect(offeredBy(row)).toEqual([
      "Connect",
      "Edit",
      "Tools",
      "Turn off",
      "Remove",
    ]);
    expect(isTile(row)).toBe(false);
  });

  it.each(["pat", "headers", "none"] as const)(
    "offers Turn on for an itemless legacy OAuth row with %s credential only where it can be used",
    async (kind) => {
      negotiateMethods(ALL_METHODS);
      const declaration = declaredServer({
        serverId: `legacy-${kind}`,
        name: `Legacy ${kind}`,
        item: null,
        credential: {
          kind: "oauth",
          secretId: null,
          secretName: null,
          owned: false,
        },
      });
      const base = "/api/v3/environments/env-a";
      const wire = oauthAuthnServer(declaration, "DISCONNECTED", false);
      const harness = mountSignedInTeamPage(
        poolSource("editor"),
        handlers({ servers: () => [declaration], hostServers: [] }),
      );
      harness.cloudResponses.set(`GET ${base}/mcp-servers`, () => ({
        status: 200,
        text: JSON.stringify({
          servers: [
            {
              ...wire,
              credentials: {
                oauth: { present: kind !== "none" },
                pat: { present: kind === "pat", secretId: null },
                customHeaders: { present: kind === "headers", secretId: null },
              },
            },
          ],
        }),
      }));
      harness.cloudResponses.set(`PUT ${base}/items/mcp_server`, () => ({
        status: 200,
        text: "{}",
      }));
      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      await offersRemove(declaration.name);
      const offered = offeredBy(connectorNamed(declaration.name));
      expect(offered.includes("Turn on")).toBe(kind !== "none");
      if (kind === "none") return;
      const fetchStart = harness.cloudRequests.length;
      await press(declaration.name, "Turn on");
      await waitFor(() =>
        expect(authnWritesSince(harness, fetchStart)).toEqual([
          {
            method: "PUT",
            path: `${base}/items/mcp_server`,
            body: {
              key: declaration.name,
              os: null,
              value: { mcpServerId: declaration.serverId, toolToggles: {} },
              revision: null,
              upload: null,
            },
          },
        ]),
      );
    },
  );

  /** A connector someone added, not logged in over OAuth, and its headers. */
  async function mountHeaderCredential(input: {
    readonly headers: "from the start" | "after the page read it";
  }) {
    negotiateMethods(ALL_METHODS);
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === "notion",
    );
    if (entry === undefined)
      throw new Error("Notion is missing from the catalogue.");
    const declaration = declaredServer({
      serverId: "770e8400-e29b-41d4-a716-446655440010",
      name: "Work Notion gateway",
      url: entry.url,
      credential: {
        kind: "oauth",
        secretId: null,
        secretName: null,
        owned: false,
      },
    });
    let hasHeaders = input.headers === "from the start";
    const response = () => {
      const server = oauthAuthnServer(declaration, "DISCONNECTED", false);
      return hasHeaders
        ? {
            ...server,
            credentials: {
              ...server.credentials,
              customHeaders: {
                present: true,
                secretId: "custom-header-secret",
              },
            },
          }
        : server;
    };
    const customHeaderSecret = {
      ...OWNED_MCP_SECRET,
      secretId: "custom-header-secret",
      name: `MCP_${declaration.serverId.replace(/-/g, "").toUpperCase()}_Headers`,
      destinations: [new URL(entry.url).host],
    };
    const harness = mountSignedInTeamPage(poolSource("editor"), {
      ...handlers({ servers: () => [declaration], hostServers: [] }),
      "environment.secrets.list": () => ({
        secrets: [customHeaderSecret],
        removed: [],
      }),
    });
    harness.cloudResponses.set(`GET ${BASE}/mcp-servers`, () => ({
      status: 200,
      text: JSON.stringify({ servers: [response()] }),
    }));
    let patchBody: unknown;
    harness.cloudResponses.set(
      `PATCH ${BASE}/mcp-servers/${declaration.serverId}`,
      (request) => {
        patchBody = request.body;
        Object.assign(declaration, { name: "My Notion gateway" });
        return { status: 200, text: JSON.stringify({ server: response() }) };
      },
    );
    const { wire, runtime } = await mountConnectorReturns(harness, {
      prepare: () => {
        // The server got its headers after the page read it.
        hasHeaders = true;
        return wireRefusal(409, "connector_credential_conflict", null);
      },
    });

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await offersRemove("Work Notion gateway");
    return {
      harness,
      declaration,
      customHeaderSecret,
      wire,
      runtime,
      patched: () => patchBody,
    };
  }

  it("reads a connector with its own credential as its address, with no Connect, and Edit opens its editor", async () => {
    const { wire, customHeaderSecret } = await mountHeaderCredential({
      headers: "from the start",
    });
    const row = connectorNamed("Work Notion gateway");
    expect(standingOf(row)).toBe("mcp.notion.com");
    expect(offeredBy(row)).not.toContain("Connect");

    await press("Work Notion gateway", "Edit");

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText("Name")).toHaveProperty(
      "value",
      "Work Notion gateway",
    );
    await userEvent.click(
      within(dialog).getByRole("combobox", { name: "Credential" }),
    );
    await userEvent.click(await screen.findByRole("option", { name: "None" }));
    await userEvent.click(
      within(dialog).getByRole("combobox", { name: "Credential" }),
    );
    await userEvent.click(
      await screen.findByRole("option", { name: "Secret" }),
    );
    expect(
      within(dialog).getByRole("combobox", { name: "Secret" }).textContent,
    ).toContain(customHeaderSecret.name);
    expect(wire.prepares()).toEqual([]);
  });

  it("opens the credential editor on a custom credential conflict without changing credentials", async () => {
    const { harness, declaration, wire, runtime, patched } =
      await mountHeaderCredential({ headers: "after the page read it" });
    await press("Work Notion gateway", "Connect");

    const dialog = await screen.findByRole("dialog");
    const nameInput = within(dialog).getByLabelText<HTMLInputElement>("Name");
    expect(nameInput.value).toBe("Work Notion gateway");
    expect(nameInput.disabled).toBe(false);
    expect(
      await screen.findByText(
        "Remove the existing credential before connecting.",
      ),
    ).toBeTruthy();
    // A custom server presses with its own id and revision; a catalogue id
    // never stands in for it.
    expect(wire.prepares().at(0)?.body).toMatchObject({
      purpose: "tools",
      selection: {
        catalogueId: null,
        part: "tools",
        serverId: declaration.serverId,
        offer: { tools: "disconnected", events: null },
        actionSnapshot: {
          tools: {
            serverId: declaration.serverId,
            updatedAt: "1970-01-01T00:00:00.010Z",
          },
          install: null,
        },
      },
    });
    expect(wire.starts()).toEqual([]);
    expect(runtime.opened).toEqual([]);
    expect(
      harness.cloudRequests.some(
        (request) =>
          request.method === "PUT" ||
          new URL(request.url).pathname.endsWith("/disconnect"),
      ),
    ).toBe(false);
    await userEvent.clear(nameInput);
    await userEvent.type(nameInput, "My Notion gateway");
    await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(patched()).toMatchObject({ name: "My Notion gateway" }),
    );
    expect(patched()).not.toHaveProperty("pat");
    expect(patched()).not.toHaveProperty("patSecretId");
    expect(patched()).not.toHaveProperty("customHeaders");
    await offersRemove("My Notion gateway");
    expect(
      screen.queryByText("Remove the existing credential before connecting."),
    ).toBeNull();
  });

  it.each([
    { credential: "pasted PAT", enabled: true },
    { credential: "pasted PAT", enabled: false },
    { credential: "existing PAT secret", enabled: true },
    { credential: "existing PAT secret", enabled: false },
  ])(
    "writes a Square $credential before enabling it; the token remains when enable is refused",
    async ({ credential, enabled }) => {
      negotiateMethods(ALL_METHODS);
      const entry = CONNECTOR_CATALOGUE.find(
        (candidate) => candidate.id === "square",
      );
      if (entry === undefined)
        throw new Error("Square is missing from the catalogue.");
      const serverId = "srv-square";
      const storedSecretId =
        credential === "pasted PAT"
          ? "square-stored-pat"
          : "square-existing-pat";
      let declaration = declaredServer({
        serverId,
        name: entry.id,
        url: entry.url,
        item: null,
        credential: {
          kind: "oauth",
          secretId: null,
          secretName: null,
          owned: false,
        },
      });
      const squareHost = new URL(entry.url).host;
      const eligibleSecret = {
        ...EXTERNAL_MCP_SECRET,
        secretId: "square-existing-pat",
        name: "Square API key",
        destinations: [squareHost],
      };
      const ownedMcpCredential = {
        ...OWNED_MCP_SECRET,
        secretId: "square-owned-mcp-credential",
        name: "MCP_SRV_SQUARE_Token",
        destinations: [squareHost],
      };
      const events: string[] = [];
      const harness = mountSignedInTeamPage(poolSource("editor"), {
        ...handlers({ servers: () => [declaration], hostServers: [] }),
        "environment.secrets.list": () => ({
          secrets: [eligibleSecret, ownedMcpCredential],
          removed: [],
        }),
      });
      const currentServer = () =>
        declaration.credential.kind === "oauth"
          ? oauthAuthnServer(declaration, "DISCONNECTED", false)
          : {
              ...authnMcpServer(declaration),
              authType: "PAT" as const,
              updatedAt: 11,
            };
      harness.cloudResponses.set(
        "GET /api/v3/environments/env-a/mcp-servers",
        () => ({
          status: 200,
          text: JSON.stringify({ servers: [currentServer()] }),
        }),
      );
      harness.cloudResponses.set(
        "PATCH /api/v3/environments/env-a/mcp-servers/" + serverId,
        () => {
          events.push("credential");
          declaration = {
            ...declaration,
            credential: {
              kind: "secret",
              secretId: storedSecretId,
              secretName:
                credential === "pasted PAT"
                  ? "Square token"
                  : eligibleSecret.name,
              owned: false,
            },
          };
          return {
            status: 200,
            text: JSON.stringify({ server: currentServer() }),
          };
        },
      );
      harness.cloudResponses.set(
        "PUT /api/v3/environments/env-a/items/mcp_server",
        () => {
          events.push("enable");
          if (!enabled)
            return {
              status: 409,
              text: JSON.stringify({ code: "name_taken" }),
            };
          declaration = {
            ...declaration,
            item: { key: entry.id, revision: 5, toolToggles: {}, offFor: [] },
          };
          return { status: 200, text: "{}" };
        },
      );

      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      await offersRemove("Square");
      const fetchStart = harness.cloudRequests.length;
      await press("Square", "Connect");
      const dialog = await screen.findByRole("dialog");
      await userEvent.click(
        within(dialog).getByRole("combobox", { name: "Credential" }),
      );
      expect(
        (await screen.findAllByRole("option")).map(
          (option) => option.textContent,
        ),
      ).toEqual(["Secret"]);
      await userEvent.keyboard("{Escape}");
      expect(
        within(dialog).getByRole("button", { name: "Save" }),
      ).toHaveProperty("disabled", true);
      await userEvent.click(
        within(dialog).getByRole("combobox", { name: "Secret" }),
      );
      expect(
        (await screen.findAllByRole("option")).map(
          (option) => option.textContent,
        ),
      ).toEqual(["Square API key", "Add a secret"]);
      await userEvent.keyboard("{Escape}");

      if (credential === "pasted PAT") {
        await userEvent.type(
          within(dialog).getByLabelText("Secret value"),
          "square-test-token",
        );
      } else {
        await userEvent.click(
          within(dialog).getByRole("combobox", { name: "Secret" }),
        );
        await userEvent.click(
          await screen.findByRole("option", { name: "Square API key" }),
        );
      }
      expect(
        within(dialog).getByRole("button", { name: "Save" }),
      ).toHaveProperty("disabled", false);
      await userEvent.click(
        within(dialog).getByRole("button", { name: "Save" }),
      );
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(connectorHandOver).toHaveBeenCalledWith("env-a");

      await waitFor(() => {
        expect(authnWritesSince(harness, fetchStart)).toHaveLength(2);
      });
      expect(events).toEqual(["credential", "enable"]);
      const writes = authnWritesSince(harness, fetchStart);
      expect(writes.map(({ method, path }) => ({ method, path }))).toEqual([
        {
          method: "PATCH",
          path: "/api/v3/environments/env-a/mcp-servers/" + serverId,
        },
        { method: "PUT", path: "/api/v3/environments/env-a/items/mcp_server" },
      ]);
      expect(writes[1]?.body).toMatchObject({
        key: entry.id,
        os: null,
        value: {
          mcpServerId: serverId,
          toolToggles: {},
        },
        revision: null,
        upload: null,
      });
      expect(
        harness.paramsOf("environment.configuration.mcpServers.setEnabled"),
      ).toEqual([]);
      if (enabled) {
        await waitForOffer(() =>
          expect(offeredBy(connectorNamed("Square"))).toContain("Turn off"),
        );
        expect(declaration.item?.key).toBe(entry.id);
      } else {
        await waitForOffer(() =>
          expect(offeredBy(connectorNamed("Square"))).toContain("Turn on"),
        );
        expect(declaration.item).toBeNull();
        expect(
          await screen.findByText(
            "Token saved. Square is off. Check its token and try turning it on again.",
          ),
        ).toBeTruthy();
      }
      expect(declaration.credential).toMatchObject({
        kind: "secret",
        secretId: storedSecretId,
      });
      expect(
        harness.queryClient
          .getQueryCache()
          .findAll({
            predicate: (query) =>
              query.queryKey.includes(
                "environment.configuration.mcpServers.list",
              ),
          })
          .at(0)?.state.data,
      ).toMatchObject([
        {
          serverId,
          credential: { kind: "secret", secretId: storedSecretId },
          item: enabled ? { key: entry.id } : null,
        },
      ]);
    },
  );

  it("does not enable an existing Square server without a PAT", async () => {
    negotiateMethods(ALL_METHODS);
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === "square",
    );
    if (entry === undefined)
      throw new Error("Square is missing from the catalogue.");
    const declaration = declaredServer({
      serverId: "srv-square-no-token",
      name: entry.id,
      url: entry.url,
      item: null,
      credential: {
        kind: "oauth",
        secretId: null,
        secretName: null,
        owned: false,
      },
    });
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [declaration], hostServers: [] }),
    );
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/mcp-servers",
      () => ({
        status: 200,
        text: JSON.stringify({
          servers: [oauthAuthnServer(declaration, "DISCONNECTED", false)],
        }),
      }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await offersRemove("Square");
    await press("Square", "Connect");
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("button", { name: "Save" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(
      harness.paramsOf("environment.configuration.mcpServers.setEnabled"),
    ).toEqual([]);
    await userEvent.type(within(dialog).getByLabelText("Secret value"), "   ");
    expect(within(dialog).getByRole("button", { name: "Save" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(
      harness.paramsOf("environment.configuration.mcpServers.setEnabled"),
    ).toEqual([]);
    expect(
      harness.cloudRequests.filter((request) => request.method === "PATCH"),
    ).toHaveLength(0);
  });

  it("shows and clears the fixed-client guidance in the new-server fallback form", async () => {
    negotiateMethods(ALL_METHODS);
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === "asana",
    );
    if (entry === undefined)
      throw new Error("Asana is missing from the catalogue.");
    const serverId = "770e8400-e29b-41d4-a716-446655440003";
    let declaration = declaredServer({
      serverId,
      name: entry.id,
      url: entry.url,
      item: null,
    });
    let created = false;
    let saved = false;
    const wire = () => {
      const server = oauthAuthnServer(declaration, "DISCONNECTED", false);
      return saved
        ? {
            ...server,
            authType: "PAT" as const,
            credentials: {
              ...server.credentials,
              pat: { present: true, secretId: null },
            },
          }
        : server;
    };
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({
        servers: () => (created ? [declaration] : []),
        hostServers: [],
      }),
    );
    exposeDisconnectedToolsService(harness, entry.id);
    harness.cloudResponses.set(`POST ${BASE}/mcp-servers`, () => {
      created = true;
      saved = true;
      return { status: 201, text: JSON.stringify({ server: wire() }) };
    });
    harness.cloudResponses.set(`PUT ${BASE}/items/mcp_server`, () => {
      saved = true;
      declaration = {
        ...declaration,
        item: { key: entry.id, revision: 5, toolToggles: {}, offFor: [] },
      };
      return { status: 200, text: "{}" };
    });
    harness.cloudResponses.set(`GET ${BASE}/mcp-servers`, () => ({
      status: 200,
      text: JSON.stringify({ servers: created ? [wire()] : [] }),
    }));
    // The deployment has no fixed client for Asana: the refusal comes from the
    // capability read, before any server is created.
    const { wire: returns, runtime } = await mountConnectorReturns(harness, {
      fixedMcpCatalogueIds: [],
    });

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    const asanaRow = (await screen.findAllByRole("listitem")).find((row) =>
      row.textContent.includes(entry.name),
    );
    if (asanaRow === undefined)
      throw new Error("Asana catalogue row was not rendered.");
    const requestStart = harness.cloudRequests.length;
    choose(asanaRow, "Connect");

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText("Name")).toHaveProperty(
      "value",
      entry.name,
    );
    expect(within(dialog).getByLabelText("Web address")).toHaveProperty(
      "value",
      entry.url,
    );
    expect(within(dialog).getByLabelText("Secret value")).toBeTruthy();
    expect(within(dialog).getByText(BROWSER_SIGN_IN_UNAVAILABLE)).toBeTruthy();
    expect(screen.queryAllByText(BROWSER_SIGN_IN_UNAVAILABLE)).toHaveLength(1);
    expect(toast.error).not.toHaveBeenCalled();
    expect(connectorReturnSteps(harness, requestStart)).toEqual([
      "GET capabilities",
    ]);
    expect(postPaths(harness)).toEqual([]);
    expect(returns.prepares()).toEqual([]);
    expect(runtime.opened).toEqual([]);
    await userEvent.type(
      within(dialog).getByLabelText("Secret value"),
      "synthetic-token",
    );
    await userEvent.click(within(dialog).getByRole("button", { name: "Add" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByText(BROWSER_SIGN_IN_UNAVAILABLE)).toBeNull();
    expect(postPaths(harness)).toEqual([`${BASE}/mcp-servers`]);
  });

  it("shows and clears the fixed-client guidance in the existing row's token editor", async () => {
    negotiateMethods(ALL_METHODS);
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === "asana",
    );
    if (entry === undefined)
      throw new Error("Asana is missing from the catalogue.");
    const declaration = declaredServer({
      serverId: "770e8400-e29b-41d4-a716-446655440001",
      name: entry.id,
      url: entry.url,
      item: null,
    });
    let saved = false;
    const wire = () => {
      const server = oauthAuthnServer(declaration, "DISCONNECTED", false);
      return saved
        ? {
            ...server,
            authType: "PAT" as const,
            credentials: {
              ...server.credentials,
              pat: { present: true, secretId: null },
            },
          }
        : server;
    };
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [declaration], hostServers: [] }),
    );
    harness.cloudResponses.set(`GET ${BASE}/mcp-servers`, () => ({
      status: 200,
      text: JSON.stringify({ servers: [wire()] }),
    }));
    harness.cloudResponses.set(
      `PATCH ${BASE}/mcp-servers/${declaration.serverId}`,
      () => {
        saved = true;
        return { status: 200, text: JSON.stringify({ server: wire() }) };
      },
    );
    harness.cloudResponses.set(`PUT ${BASE}/items/mcp_server`, () => ({
      status: 200,
      text: "{}",
    }));
    const { wire: returns } = await mountConnectorReturns(harness, {
      prepare: () => wireRefusal(409, "oauth_client_unconfigured", null),
    });
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await offersRemove("Asana");
    const fetchStart = harness.cloudRequests.length;
    await userEvent.click(
      within(connectorNamed("Asana")).getByRole("button", { name: "Connect" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText("Web address")).toHaveProperty(
      "value",
      entry.url,
    );
    expect(within(dialog).getByLabelText("Secret value")).toBeTruthy();
    expect(within(dialog).getByText(BROWSER_SIGN_IN_UNAVAILABLE)).toBeTruthy();
    expect(screen.queryAllByText(BROWSER_SIGN_IN_UNAVAILABLE)).toHaveLength(1);
    expect(
      authnWritesSince(harness, fetchStart).map(({ method, path }) => ({
        method,
        path,
      })),
    ).toEqual([
      { method: "POST", path: `${BASE}/connector-returns/mcp/prepare` },
    ]);
    expect(returns.prepares().at(0)?.body).toMatchObject({
      selection: { catalogueId: null, serverId: declaration.serverId },
    });
    await userEvent.type(
      within(dialog).getByLabelText("Secret value"),
      "synthetic-token",
    );
    await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByText(BROWSER_SIGN_IN_UNAVAILABLE)).toBeNull();
  });

  describe("a server created before a fixed-client refusal", () => {
    const createdId = "770e8400-e29b-41d4-a716-446655440002";

    /** Asana's row with no server yet; the refusal comes from prepare, after the create. */
    async function mountCreatedBeforeRefusal() {
      negotiateMethods(ALL_METHODS);
      const entry = CONNECTOR_CATALOGUE.find(
        (candidate) => candidate.id === "asana",
      );
      if (entry === undefined)
        throw new Error("Asana is missing from the catalogue.");
      let declaration = declaredServer({
        serverId: createdId,
        name: entry.id,
        url: entry.url,
        item: null,
      });
      let created = false;
      let saved = false;
      let refused = false;
      const held = Promise.withResolvers<{ status: number; text: string }>();
      const listRead = Promise.withResolvers<void>();
      const wireServer = () => {
        const server = oauthAuthnServer(declaration, "DISCONNECTED", false);
        return saved
          ? {
              ...server,
              authType: "PAT" as const,
              credentials: {
                ...server.credentials,
                pat: { present: true, secretId: null },
              },
            }
          : server;
      };
      const harness = mountSignedInTeamPage(
        poolSource("editor"),
        handlers({
          servers: () => (created ? [declaration] : []),
          hostServers: [],
        }),
      );
      const createdSnapshot = {
        tools: { serverId: createdId, updatedAt: "2026-12-12T08:31:00.000Z" },
        install: null,
      };
      harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
        status: 200,
        text: JSON.stringify({
          connectors: [
            {
              catalogueId: "linear",
              tools: { status: "disconnected", serverId: null },
              events: null,
              actionSnapshot: EMPTY_ACTION_SNAPSHOT,
            },
            {
              catalogueId: entry.id,
              tools: {
                status: "disconnected",
                serverId: created ? createdId : null,
              },
              events: null,
              actionSnapshot: created ? createdSnapshot : EMPTY_ACTION_SNAPSHOT,
            },
          ],
        }),
      }));
      harness.cloudResponses.set(`GET ${BASE}/mcp-servers`, () => {
        if (refused) {
          listRead.resolve();
          return held.promise;
        }
        return {
          status: 200,
          text: JSON.stringify({ servers: created ? [wireServer()] : [] }),
        };
      });
      harness.cloudResponses.set(`POST ${BASE}/mcp-servers`, () => {
        created = true;
        return { status: 201, text: JSON.stringify({ server: wireServer() }) };
      });
      harness.cloudResponses.set(
        `PATCH ${BASE}/mcp-servers/${createdId}`,
        () => {
          saved = true;
          return {
            status: 200,
            text: JSON.stringify({ server: wireServer() }),
          };
        },
      );
      harness.cloudResponses.set(`PUT ${BASE}/items/mcp_server`, () => {
        declaration = {
          ...declaration,
          item: { key: entry.id, revision: 5, toolToggles: {}, offFor: [] },
        };
        return { status: 200, text: "{}" };
      });
      const signIn = controlTeamSignIn(harness);
      const returns = await mountConnectorReturns(harness, {
        prepare: () => {
          refused = true;
          return wireRefusal(409, "oauth_client_unconfigured", null);
        },
      });
      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      await waitFor(() => expectTile("Asana"));
      return {
        harness,
        entry,
        createdSnapshot,
        signIn,
        ...returns,
        release: () =>
          held.resolve({
            status: 200,
            text: JSON.stringify({ servers: [wireServer()] }),
          }),
        listReadStarted: listRead.promise,
      };
    }

    function linearConnect(): HTMLElement {
      return screen.getByRole("button", { name: "Connect Linear" });
    }

    it("adds a token to the created row once its list read returns", async () => {
      const mounted = await mountCreatedBeforeRefusal();
      const { harness, entry, createdSnapshot, wire } = mounted;
      expect(linearConnect().getAttribute("aria-disabled")).toBeNull();
      const fetchStart = harness.cloudRequests.length;
      await press("Asana", "Connect");
      await mounted.listReadStarted;
      await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
      // The lookup holds every other press until the created server is read.
      expect(linearConnect().getAttribute("aria-disabled")).toBe("true");
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(
        authnWritesSince(harness, fetchStart).filter(
          (write) =>
            write.method === "POST" && write.path === `${BASE}/mcp-servers`,
        ),
      ).toHaveLength(1);
      mounted.release();
      const dialog = await screen.findByRole("dialog");
      expect(within(dialog).getByLabelText("Web address")).toHaveProperty(
        "value",
        entry.url,
      );
      expect(
        within(dialog).getByText(BROWSER_SIGN_IN_UNAVAILABLE),
      ).toBeTruthy();
      expect(screen.queryAllByText(BROWSER_SIGN_IN_UNAVAILABLE)).toHaveLength(
        1,
      );
      await waitFor(() => {
        expect(
          JSON.stringify(
            harness.queryClient.getQueriesData({
              queryKey: ["environment", "connector-services"],
            }),
          ),
        ).toContain(createdSnapshot.tools.updatedAt);
      });
      await userEvent.type(
        within(dialog).getByLabelText("Secret value"),
        "test-token",
      );
      await userEvent.click(
        within(dialog).getByRole("button", { name: "Save" }),
      );
      await waitFor(() =>
        expect(
          authnWritesSince(harness, fetchStart).map(({ method, path }) => ({
            method,
            path,
          })),
        ).toEqual([
          { method: "POST", path: `${BASE}/mcp-servers` },
          { method: "POST", path: `${BASE}/connector-returns/mcp/prepare` },
          { method: "PATCH", path: `${BASE}/mcp-servers/${createdId}` },
          { method: "PUT", path: `${BASE}/items/mcp_server` },
        ]),
      );
      const writes = authnWritesSince(harness, fetchStart);
      expect(writes[0]?.body).toMatchObject({
        catalogueId: entry.id,
        actionSnapshot: EMPTY_ACTION_SNAPSHOT,
      });
      expect(wire.prepares().at(0)?.body).toMatchObject({
        selection: {
          catalogueId: entry.id,
          serverId: createdId,
          actionSnapshot: createdSnapshot,
        },
      });
      expect(writes[2]?.body).toMatchObject({
        catalogueId: entry.id,
        actionSnapshot: createdSnapshot,
      });
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(screen.queryByText(BROWSER_SIGN_IN_UNAVAILABLE)).toBeNull();
    });

    it("does not open the token editor for a held lookup once the originating sign-in has ended", async () => {
      const mounted = await mountCreatedBeforeRefusal();
      const { harness, signIn } = mounted;
      const listFetching = () =>
        harness.queryClient.isFetching({
          predicate: (query) =>
            query.queryKey.includes(
              "environment.configuration.mcpServers.list",
            ),
        });
      await press("Asana", "Connect");
      await mounted.listReadStarted;
      expect(listFetching()).toBeGreaterThan(0);

      // Only the sign-in that pressed ends; the page stays visible.
      signIn.reenter();
      mounted.release();
      await waitFor(() => expect(listFetching()).toBe(0));
      await act(async () => {
        await harness.queryClient.invalidateQueries({
          queryKey: ["environment", "connector-services"],
        });
      });
      // An enabled Linear press shows the lookup released its hold.
      await waitFor(() =>
        expect(linearConnect().getAttribute("aria-disabled")).toBeNull(),
      );
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByText(BROWSER_SIGN_IN_UNAVAILABLE)).toBeNull();
    });
  });

  it.each([
    { label: "omits the created server", listFailure: false },
    { label: "fails to reload the server list", listFailure: true },
  ])(
    "keeps browser sign-in guidance when the created server cannot be reloaded and the list $label",
    async ({ listFailure }) => {
      negotiateMethods(ALL_METHODS);
      const entry = CONNECTOR_CATALOGUE.find(
        (candidate) => candidate.id === "asana",
      );
      if (entry === undefined)
        throw new Error("Asana is missing from the catalogue.");
      const declaration = declaredServer({
        serverId: SELECTED_TOOLS_SERVER_ID,
        name: entry.id,
        url: entry.url,
        item: null,
      });
      let created = false;
      let refused = false;
      const list: ListControl = {
        mode: "open",
        held: Promise.withResolvers<void>(),
      };
      const server = oauthAuthnServer(declaration, "DISCONNECTED", false);
      const harness = mountSignedInTeamPage(
        poolSource("editor"),
        handlers({ servers: () => [], hostServers: [] }),
      );
      const linear = {
        catalogueId: "linear",
        tools: { status: "disconnected", serverId: null },
        events: null,
        actionSnapshot: EMPTY_ACTION_SNAPSHOT,
      };
      harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
        status: 200,
        text: JSON.stringify({
          connectors: [
            {
              catalogueId: entry.id,
              tools: {
                status: "disconnected",
                serverId: created ? declaration.serverId : null,
              },
              events: null,
              actionSnapshot: created
                ? CREATED_ACTION_SNAPSHOT
                : EMPTY_ACTION_SNAPSHOT,
            },
            // Only the failed-list variant offers a second connector, so its
            // row proves the page is on its rows, not the gate.
            ...(refused && listFailure ? [linear] : []),
          ],
        }),
      }));
      harness.cloudResponses.set(`GET ${BASE}/mcp-servers`, async () => {
        if (list.mode === "held") {
          await list.held.promise;
          return { status: 500, text: JSON.stringify({}) };
        }
        if (list.mode === "failing")
          return { status: 500, text: JSON.stringify({}) };
        if (list.mode === "recovered")
          return {
            status: 200,
            text: JSON.stringify({ servers: [server] }),
          };
        return {
          status: 200,
          text: JSON.stringify({
            servers: created && !refused ? [server] : [],
          }),
        };
      });
      harness.cloudResponses.set(`POST ${BASE}/mcp-servers`, () => {
        created = true;
        return { status: 201, text: JSON.stringify({ server }) };
      });
      const { wire } = await mountConnectorReturns(harness, {
        prepare: () => {
          refused = true;
          if (listFailure) list.mode = "held";
          return wireRefusal(409, "oauth_client_unconfigured", null);
        },
      });

      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      await press("Asana", "Connect");

      if (listFailure) {
        await expectFailedListGateThenRecovery(harness, list);
      } else {
        expect(await screen.findByText(NO_BROWSER_LOGIN_LINE)).toBeTruthy();
        expect(
          await screen.findByText("Couldn't read this connector. Try again."),
        ).toBeTruthy();
      }
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(wire.prepares()).toHaveLength(1);
      expect(wire.starts()).toEqual([]);
      expect(
        postPaths(harness).filter((path) => path === `${BASE}/mcp-servers`),
      ).toHaveLength(1);
    },
  );

  it("connects first-time Linear from the visit when tools has no server id yet", async () => {
    negotiateMethods(ALL_METHODS);
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === "linear",
    );
    if (entry === undefined)
      throw new Error("Linear is missing from the catalogue.");
    const declaration = declaredServer({
      serverId: SELECTED_TOOLS_SERVER_ID,
      name: entry.id,
      url: entry.url,
      item: null,
      credential: {
        kind: "oauth",
        secretId: null,
        secretName: null,
        owned: false,
      },
    });
    let created = false;
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [], hostServers: [] }),
    );
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
      status: 200,
      text: JSON.stringify({
        connectors: [
          {
            catalogueId: "linear",
            tools: {
              status: "disconnected",
              serverId: created ? SELECTED_TOOLS_SERVER_ID : null,
            },
            events: null,
            actionSnapshot: created
              ? CREATED_ACTION_SNAPSHOT
              : EMPTY_ACTION_SNAPSHOT,
          },
        ],
      }),
    }));
    harness.cloudResponses.set(`GET ${BASE}/mcp-servers`, () => ({
      status: 200,
      text: JSON.stringify({
        servers: created
          ? [oauthAuthnServer(declaration, "DISCONNECTED", false)]
          : [],
      }),
    }));
    harness.cloudResponses.set(`POST ${BASE}/mcp-servers`, () => {
      created = true;
      return {
        status: 201,
        text: JSON.stringify({
          server: oauthAuthnServer(declaration, "DISCONNECTED", false),
        }),
      };
    });
    const { wire, runtime } = await mountConnectorReturns(harness, {});
    render(
      <EnvironmentMcpServersPage
        visit={{
          environmentId: "env-a",
          catalogueId: "linear",
          onReturn: () => undefined,
        }}
      />,
      { wrapper: harness.Wrapper },
    );
    expect(await screen.findByRole("button", { name: "Cancel" })).toBeTruthy();
    const continueInBrowser = await screen.findByRole("button", {
      name: "Continue in browser",
    });
    if (!(continueInBrowser instanceof HTMLButtonElement)) {
      throw new Error("Continue in browser is not a button");
    }
    await waitFor(() => expect(continueInBrowser.disabled).toBe(false));
    await userEvent.click(continueInBrowser);

    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    expect(postPaths(harness)).toEqual([
      `${BASE}/mcp-servers`,
      `${BASE}/connector-returns/mcp/prepare`,
      `${BASE}/connector-returns/mcp/start`,
    ]);
    expect(
      requestIndex(harness, "GET", `${BASE}/connector-returns/capabilities`),
    ).toBeLessThan(requestIndex(harness, "POST", `${BASE}/mcp-servers`));
    expect(wire.prepares().at(0)?.body).toMatchObject({
      purpose: "tools",
      selection: {
        catalogueId: "linear",
        part: "tools",
        serverId: SELECTED_TOOLS_SERVER_ID,
        actionSnapshot: CREATED_ACTION_SNAPSHOT,
      },
    });
  });

  it("creates a no-sign-in catalogue server with one POST carrying the rendered absence fence and no server id", async () => {
    negotiateMethods(ALL_METHODS);
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === "context7",
    );
    if (entry === undefined)
      throw new Error("Context7 is missing from the catalogue.");
    const createdId = "880e8400-e29b-41d4-a716-446655440020";
    const created = declaredServer({
      serverId: createdId,
      name: entry.id,
      url: entry.url,
      item: null,
    });
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [], hostServers: [] }),
    );
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
      status: 200,
      text: JSON.stringify({
        connectors: [
          {
            catalogueId: entry.id,
            tools: { status: "disconnected", serverId: null },
            events: null,
            actionSnapshot: EMPTY_ACTION_SNAPSHOT,
          },
        ],
      }),
    }));
    harness.cloudResponses.set(`GET ${BASE}/mcp-servers`, () => ({
      status: 200,
      text: JSON.stringify({ servers: [] }),
    }));
    harness.cloudResponses.set(`POST ${BASE}/mcp-servers`, () => ({
      status: 201,
      text: JSON.stringify({ server: authnMcpServer(created) }),
    }));
    harness.cloudResponses.set(`PUT ${BASE}/items/mcp_server`, () => ({
      status: 200,
      text: "{}",
    }));

    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await press(entry.name, "Connect");

    // The hand-over is the create's last effect; the checks below follow it.
    await waitFor(() =>
      expect(connectorHandOver).toHaveBeenCalledWith("env-a"),
    );
    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
    const writes = authnWritesSince(harness, 0);
    expect(writes.map(({ method, path }) => ({ method, path }))).toEqual([
      { method: "POST", path: `${BASE}/mcp-servers` },
      { method: "PUT", path: `${BASE}/items/mcp_server` },
    ]);
    expect(writes[0]?.body).toMatchObject({
      name: entry.id,
      transport: "http",
      url: entry.url,
      catalogueId: entry.id,
      actionSnapshot: EMPTY_ACTION_SNAPSHOT,
    });
    expect(writes[0]?.body).not.toHaveProperty("serverId");
    expect(writes[1]?.body).toEqual({
      key: entry.id,
      os: null,
      value: { mcpServerId: createdId, toolToggles: {} },
      revision: null,
      upload: null,
    });
    // This catalogue entry needs no sign-in: no return is read or started.
    expect(connectorReturnSteps(harness, 0)).toEqual([]);
  });

  it("keeps Add custom connected to the existing HTTP and command form", async () => {
    negotiateMethods(ALL_METHODS);
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      handlers({ servers: () => [], hostServers: [] }),
    );
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/mcp-servers",
      () => ({ status: 200, text: JSON.stringify({ servers: [] }) }),
    );
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });

    fireEvent.click(await screen.findByRole("button", { name: "Add custom" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText("Name")).toBeTruthy();
    expect(within(dialog).getByLabelText("Web address")).toBeTruthy();
    await userEvent.click(within(dialog).getByLabelText("Server type"));
    await userEvent.click(screen.getByRole("option", { name: "Command" }));
    expect(within(dialog).getByLabelText("Command")).toBeTruthy();
    expect(
      within(dialog).getByLabelText("Arguments, one per line"),
    ).toBeTruthy();
  });
});

describe("one press creates then connects", () => {
  const OTHER_TOOLS_SERVER_ID = "880e8400-e29b-41d4-a716-446655440003";

  function notionEntry() {
    const entry = CONNECTOR_CATALOGUE.find(
      (candidate) => candidate.id === "notion",
    );
    if (entry === undefined) {
      throw new Error("Notion is missing from the catalogue.");
    }
    return entry;
  }

  function servicesServerId(services: "match" | "other" | "absent") {
    if (services === "match") return SELECTED_TOOLS_SERVER_ID;
    if (services === "other") return OTHER_TOOLS_SERVER_ID;
    return null;
  }

  function freshSnapshot(serverId: string) {
    return {
      tools: { serverId, updatedAt: "2026-12-12T08:31:00.000Z" },
      install: null,
    };
  }

  async function pressNotionConnect(input: {
    readonly createStatus: 201 | 401 | 409;
    readonly services: "match" | "other" | "absent";
    readonly prepare: ConnectorReturnWireOptions["prepare"];
    readonly switchSignIn: boolean;
  }) {
    negotiateMethods(ALL_METHODS);
    const entry = notionEntry();
    const declaration = declaredServer({
      serverId: SELECTED_TOOLS_SERVER_ID,
      name: entry.id,
      url: entry.url,
      item: null,
      credential: {
        kind: "oauth",
        secretId: null,
        secretName: null,
        owned: false,
      },
    });
    let created = false;
    const harness = mountSignedInTeamPage(
      poolSource("editor"),
      // The server list shows the created server once the create has answered.
      handlers({
        servers: () =>
          created && input.createStatus === 201 ? [declaration] : [],
        hostServers: [],
      }),
    );
    harness.cloudResponses.set(`GET ${BASE}/mcp-servers`, () => ({
      status: 200,
      text: JSON.stringify({
        servers:
          created && input.createStatus === 201
            ? [oauthAuthnServer(declaration, "DISCONNECTED", false)]
            : [],
      }),
    }));
    harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => {
      const serverId = servicesServerId(input.services);
      const show = created && serverId !== null;
      return {
        status: 200,
        text: JSON.stringify({
          connectors: [
            {
              catalogueId: "notion",
              tools: {
                status: "disconnected",
                serverId: show ? serverId : null,
              },
              events: null,
              actionSnapshot: show
                ? freshSnapshot(serverId)
                : EMPTY_ACTION_SNAPSHOT,
            },
          ],
        }),
      };
    });
    const signIn = input.switchSignIn ? controlTeamSignIn(harness) : null;
    harness.cloudResponses.set(`POST ${BASE}/mcp-servers`, () => {
      created = true;
      signIn?.reenter();
      if (input.createStatus === 409)
        return wireRefusal(409, "revision_conflict", null);
      if (input.createStatus === 401) return { status: 401, text: "{}" };
      return {
        status: 201,
        text: JSON.stringify({
          server: oauthAuthnServer(declaration, "DISCONNECTED", false),
        }),
      };
    });
    const returns = await mountConnectorReturns(harness, {
      prepare: input.prepare,
    });
    render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
    await press("Notion", "Connect");
    return { harness, ...returns };
  }

  it("creates the server after the capability read, prepares its fresh snapshot, and starts once", async () => {
    const { harness, wire, runtime } = await pressNotionConnect({
      createStatus: 201,
      services: "match",
      prepare: null,
      switchSignIn: false,
    });
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    expect(postPaths(harness)).toEqual([
      `${BASE}/mcp-servers`,
      `${BASE}/connector-returns/mcp/prepare`,
      `${BASE}/connector-returns/mcp/start`,
    ]);
    expect(
      requestIndex(harness, "GET", `${BASE}/connector-returns/capabilities`),
    ).toBeLessThan(requestIndex(harness, "POST", `${BASE}/mcp-servers`));
    expect(wire.prepares().at(0)?.body).toMatchObject({
      selection: {
        catalogueId: "notion",
        part: "tools",
        serverId: SELECTED_TOOLS_SERVER_ID,
        actionSnapshot: freshSnapshot(SELECTED_TOOLS_SERVER_ID),
      },
    });
    expect(wire.starts()).toHaveLength(1);
  });

  it("stops waiting through the attempt's own cancel and returns the row to Connect", async () => {
    const { wire, runtime } = await pressNotionConnect({
      createStatus: 201,
      services: "match",
      prepare: null,
      switchSignIn: false,
    });
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    expect(await screen.findByText("Waiting for Notion")).toBeTruthy();
    await press("Notion", "Cancel");

    await waitFor(() =>
      expect(
        wire.attemptCalls().filter((call) => call.operation === "cancel"),
      ).toHaveLength(1),
    );
    await waitForOffer(() =>
      expect(offeredBy(connectorNamed("Notion"))).toContain("Connect"),
    );
    expect(wire.starts()).toHaveLength(1);
    expect(runtime.saved()).toEqual([]);
  });

  it("stops after a create conflict and does not prepare", async () => {
    const { harness, wire } = await pressNotionConnect({
      createStatus: 409,
      services: "absent",
      prepare: null,
      switchSignIn: false,
    });
    expect(await screen.findByText(REVISION_CONFLICT_LINE)).toBeTruthy();
    expect(postPaths(harness)).toEqual([`${BASE}/mcp-servers`]);
    expect(wire.capabilityReads()).toBe(1);
    expect(wire.prepares()).toEqual([]);
  });

  it("preserves a sign-in refusal for an empty create 401 and does not prepare", async () => {
    const { harness, wire } = await pressNotionConnect({
      createStatus: 401,
      services: "absent",
      prepare: null,
      switchSignIn: false,
    });

    expect(await screen.findByText("Sign in to Traycer")).toBeTruthy();
    expect(postPaths(harness)).toEqual([`${BASE}/mcp-servers`]);
    expect(wire.prepares()).toEqual([]);
  });

  it("stops when the fresh row is a different server", async () => {
    const { harness, wire } = await pressNotionConnect({
      createStatus: 201,
      services: "other",
      prepare: null,
      switchSignIn: false,
    });
    expect(await screen.findByText(REVISION_CONFLICT_LINE)).toBeTruthy();
    expect(postPaths(harness)).toEqual([`${BASE}/mcp-servers`]);
    expect(wire.prepares()).toEqual([]);
  });

  it("stops when the sign-in changes before prepare", async () => {
    const { harness, wire } = await pressNotionConnect({
      createStatus: 201,
      services: "match",
      prepare: null,
      switchSignIn: true,
    });
    await waitFor(() =>
      expect(
        requestIndex(harness, "POST", `${BASE}/mcp-servers`),
      ).toBeGreaterThanOrEqual(0),
    );
    // The press has finished once nothing is mutating: it stopped, not waited.
    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
    expect(postPaths(harness)).toEqual([`${BASE}/mcp-servers`]);
    expect(wire.prepares()).toEqual([]);
  });

  it("stops after a prepare conflict and does not resend or start", async () => {
    const { harness, wire } = await pressNotionConnect({
      createStatus: 201,
      services: "match",
      prepare: () => wireRefusal(409, "revision_conflict", null),
      switchSignIn: false,
    });
    expect(await screen.findByText(REVISION_CONFLICT_LINE)).toBeTruthy();
    expect(postPaths(harness)).toEqual([
      `${BASE}/mcp-servers`,
      `${BASE}/connector-returns/mcp/prepare`,
    ]);
    expect(wire.prepares().at(0)?.body).toMatchObject({
      selection: { actionSnapshot: freshSnapshot(SELECTED_TOOLS_SERVER_ID) },
    });
    expect(wire.starts()).toEqual([]);
  });

  it("preserves a sign-in refusal for an empty prepare 401 without retrying", async () => {
    const { harness, wire } = await pressNotionConnect({
      createStatus: 201,
      services: "match",
      prepare: () => ({ status: 401, text: "{}" }),
      switchSignIn: false,
    });

    expect(await screen.findByText("Sign in to Traycer")).toBeTruthy();
    expect(postPaths(harness)).toEqual([
      `${BASE}/mcp-servers`,
      `${BASE}/connector-returns/mcp/prepare`,
    ]);
    expect(wire.prepares()).toHaveLength(1);
    expect(wire.starts()).toEqual([]);
  });
});
