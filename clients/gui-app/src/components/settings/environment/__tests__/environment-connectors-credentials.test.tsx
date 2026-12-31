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
  addressBox,
  field,
  json,
  KEY,
  press as pressInForm,
  type,
} from "./custom-connector-form-test-support";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CONNECTOR_CATALOGUE } from "@traycer/protocol/environment/connector-catalogue";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import { declaredServer, negotiateMethods } from "./mcp-skills-test-support";
import { authnMcpServer } from "./team-environment-cloud-handlers";
import {
  mountSignedInTeamPage,
  poolSource,
} from "./team-configuration-test-support";
import { BASE } from "./environment-connectors-support";
import {
  mountConnectorReturns,
  wireRefusal,
} from "./connector-return-runtime-test-support";
import {
  connectorNamed,
  isTile,
  offeredBy,
  standingOf,
  waitForOffer,
} from "./connector-list-test-support";
import { press } from "./environment-connectors-plain-row-support";
import {
  acceptKeys,
  finishForm,
  offersRemove,
} from "./environment-connectors-sign-in-support";

describe("Connector sign-in", () => {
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
              key: `Legacy-${kind}`,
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

  const HEADER_NAME = "X-Workspace";

  /** The connector's saved header: its name, and no value. */
  function expectSavedHeader(dialog: HTMLElement): void {
    expect(field("Header name").value).toBe(HEADER_NAME);
    expect(within(dialog).queryByLabelText("Header value")).toBeNull();
    expect(within(dialog).getByText("Saved")).toBeTruthy();
  }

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
    harness.cloudResponses.set(
      `GET ${BASE}/mcp-servers/${declaration.serverId}/sign-in`,
      () =>
        json(200, {
          signIn: "none",
          keyHeader: null,
          secret: null,
          headerNames: hasHeaders ? [HEADER_NAME] : [],
        }),
    );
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
      wire,
      runtime,
      patched: () => patchBody,
    };
  }

  it("reads a connector with its own credential as its address, with no Connect, and Edit opens its editor", async () => {
    const { wire } = await mountHeaderCredential({
      headers: "from the start",
    });
    const row = connectorNamed("Work Notion gateway");
    expect(standingOf(row)).toBe("mcp.notion.com");
    expect(offeredBy(row)).not.toContain("Connect");

    await press("Work Notion gateway", "Edit");

    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByRole("textbox", { name: "Name" });
    expect(field("Name").value).toBe("Work Notion gateway");
    expectSavedHeader(dialog);
    expect(wire.prepares()).toEqual([]);
  });

  it("opens the credential editor on a custom credential conflict without changing credentials", async () => {
    const { harness, declaration, wire, runtime, patched } =
      await mountHeaderCredential({ headers: "after the page read it" });
    await press("Work Notion gateway", "Connect");

    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByRole("textbox", { name: "Name" });
    expect(field("Name").value).toBe("Work Notion gateway");
    expect(addressBox().value).toBe(declaration.url);
    expectSavedHeader(dialog);
    expect(
      within(dialog).getByText(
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
          request.method === "PATCH" ||
          new URL(request.url).pathname.endsWith("/disconnect"),
      ),
    ).toBe(false);
    type(field("Name"), "My Notion gateway");
    pressInForm("Save");
    await finishForm("My Notion gateway saved");
    expect(patched()).toMatchObject({ name: "My Notion gateway" });
    expect(patched()).not.toHaveProperty("pat");
    expect(patched()).not.toHaveProperty("patSecretId");
    expect(patched()).not.toHaveProperty("customHeaders");
    expect(patched()).not.toHaveProperty("customHeaderChanges");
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

      acceptKeys(harness);
      render(<EnvironmentMcpServersPage />, { wrapper: harness.Wrapper });
      await offersRemove("Square");
      const fetchStart = harness.cloudRequests.length;
      await press("Square", "Connect");
      await screen.findByRole("dialog");
      if (credential === "pasted PAT") type(field("API key"), KEY);
      else {
        pressInForm("Use a saved secret");
        const picker = await screen.findByRole("combobox", {
          name: "Saved secret",
        });
        await waitFor(() => expect(picker).toHaveProperty("disabled", false));
        fireEvent.keyDown(picker, { key: "ArrowDown" });
        expect(
          (await screen.findAllByRole("option")).map(
            (option) => option.textContent,
          ),
        ).toEqual([eligibleSecret.name]);
        fireEvent.click(
          screen.getByRole("option", { name: eligibleSecret.name }),
        );
      }
      pressInForm("Add");
      if (enabled) await finishForm("Square connected");
      else await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(connectorHandOver).toHaveBeenCalledWith("env-a");

      await waitFor(() => {
        expect(events).toEqual(["credential", "enable"]);
      });
      const [tried, ...writes] = authnWritesSince(harness, fetchStart);
      expect(tried.path).toBe(`${BASE}/mcp-servers/check`);
      expect(writes.map(({ method, path }) => ({ method, path }))).toEqual([
        {
          method: "PATCH",
          path: "/api/v3/environments/env-a/mcp-servers/" + serverId,
        },
        { method: "PUT", path: "/api/v3/environments/env-a/items/mcp_server" },
      ]);
      expect(writes[0]?.body).toMatchObject(
        credential === "pasted PAT"
          ? { pat: KEY }
          : { patSecretId: eligibleSecret.secretId },
      );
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
    for (const empty of ["", "   "]) {
      type(field("API key"), empty);
      pressInForm("Add");
      expect(within(dialog).getByText("Paste the key")).toBeTruthy();
      expect(harness.queryClient.isMutating()).toBe(0);
    }
    expect(authnWritesSince(harness, 0)).toEqual([]);
    expect(
      harness.paramsOf("environment.configuration.mcpServers.setEnabled"),
    ).toEqual([]);
  });
});
