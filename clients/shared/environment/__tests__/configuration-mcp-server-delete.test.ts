import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import {
  connectConfigurationMcpServer,
  createConfigurationOAuthMcpServer,
  deleteConfigurationMcpServer,
  disconnectConfigurationMcpServer,
  putConfigurationMcpServer,
} from "../configuration-settings";
import type { EnvironmentConfigurationMcpServerPutRequestV11 } from "@traycer/protocol/host/environment/configuration-contracts";
import {
  createEnvironmentCloud,
  MANAGED_GITHUB_SERVER,
  MCP_SERVER_BODY,
} from "./environment-cloud-test-support";

const ENVIRONMENT_ID = "env-1";
const ENVIRONMENT_URL = `https://authn.example.test/api/v3/environments/${ENVIRONMENT_ID}`;
const SERVER_URL = `${ENVIRONMENT_URL}/mcp-servers/${MCP_SERVER_BODY.server.id}`;
const MCP_SERVERS_URL = `${ENVIRONMENT_URL}/mcp-servers`;

/** An authn with no `mcp_server` item, which refuses every item write. */
function stubAuthn(servers: readonly unknown[]): Mock<typeof fetch> {
  const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
    if (init?.method === "GET") {
      return String(_input) === MCP_SERVERS_URL
        ? Response.json({ servers })
        : Response.json({ items: [] });
    }
    if (init?.method === "POST") return Response.json(MCP_SERVER_BODY);
    if (init?.method === "DELETE") return Response.json({ deleted: true });
    return Response.json(
      { code: "revision_conflict", current: null },
      { status: 409 },
    );
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function expectMcpServerPreflight(fetchMock: Mock<typeof fetch>): void {
  const call = fetchMock.mock.calls.find(
    ([input, init]) =>
      String(input) === MCP_SERVERS_URL && init?.method === "GET",
  );
  expect(call).toBeDefined();
  expect(
    new Headers(call?.[1]?.headers).get("x-traycer-host-capabilities"),
  ).toBe("github-connect");
}

function expectServerRowDelete(fetchMock: Mock<typeof fetch>): void {
  const [url, init] = fetchMock.mock.lastCall ?? [];
  expect(url).toBe(SERVER_URL);
  expect(init?.method).toBe("DELETE");
  expect(new Headers(init?.headers).get("Content-Type")).toBe(
    "application/json",
  );
  expect(init?.body).toBe("{}");
}

const RELEASED_CREATE_BODY =
  '{"name":"docs","transport":"http","url":"https://docs.example.test/mcp","command":null,"args":[],"env":[],"toolToggles":{},"pat":null,"customHeaders":null}';

function sentBody(
  fetchMock: Mock<typeof fetch>,
  method: string,
  url: string,
): BodyInit | null | undefined {
  const call = fetchMock.mock.calls.find(
    ([input, init]) => String(input) === url && init?.method === method,
  );
  expect(call).toBeDefined();
  return call?.[1]?.body;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("an MCP server row's DELETE", () => {
  it("carries an empty JSON object when the server is deleted", async () => {
    const fetchMock = stubAuthn([MCP_SERVER_BODY.server]);

    await deleteConfigurationMcpServer(
      createEnvironmentCloud("bearer"),
      {
        environmentId: ENVIRONMENT_ID,
        serverId: MCP_SERVER_BODY.server.id,
      },
      null,
    );

    expectServerRowDelete(fetchMock);
    expectMcpServerPreflight(fetchMock);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(MCP_SERVERS_URL);
    expect(String(fetchMock.mock.calls[1]?.[0])).toBe(
      `${ENVIRONMENT_URL}/items?kind=mcp_server`,
    );
  });

  it("carries an empty JSON object when a new server's item write is refused", async () => {
    const fetchMock = stubAuthn([MCP_SERVER_BODY.server]);

    const result = await putConfigurationMcpServer(
      createEnvironmentCloud("bearer"),
      {
        environmentId: ENVIRONMENT_ID,
        serverId: null,
        name: MCP_SERVER_BODY.server.name,
        transport: "http",
        url: MCP_SERVER_BODY.server.url,
        command: null,
        args: [],
        env: [],
        toolToggles: {},
        offFor: [],
        credential: { kind: "none" },
      },
      null,
      null,
    );

    expect(result).toEqual({
      outcome: "refused",
      reason: "name_taken",
      serverId: null,
    });
    expect(sentBody(fetchMock, "POST", `${ENVIRONMENT_URL}/mcp-servers`)).toBe(
      RELEASED_CREATE_BODY,
    );
    expectServerRowDelete(fetchMock);
  });

  it("sends the rendered catalogue snapshot and does not walk items", async () => {
    const fetchMock = stubAuthn([MCP_SERVER_BODY.server]);
    const actionSnapshot = {
      tools: {
        serverId: MCP_SERVER_BODY.server.id,
        updatedAt: "2026-12-12T00:00:00.000Z",
      },
      install: null,
    };

    await deleteConfigurationMcpServer(
      createEnvironmentCloud("bearer"),
      {
        environmentId: ENVIRONMENT_ID,
        serverId: MCP_SERVER_BODY.server.id,
      },
      { catalogueId: "github", actionSnapshot },
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expectMcpServerPreflight(fetchMock);
    const [url, init] = fetchMock.mock.lastCall ?? [];
    expect(url).toBe(SERVER_URL);
    expect(init?.method).toBe("DELETE");
    expect(JSON.parse(String(init?.body))).toEqual({
      catalogueId: "github",
      actionSnapshot,
    });
  });

  it.each([
    { label: "without a fence", fence: null },
    {
      label: "with a fence",
      fence: {
        catalogueId: "github",
        actionSnapshot: { tools: null, install: null },
      },
    },
  ] as const)(
    "refuses a managed GitHub row before DELETE $label",
    async ({ fence }) => {
      const fetchMock = stubAuthn([MANAGED_GITHUB_SERVER]);

      await expect(
        deleteConfigurationMcpServer(
          createEnvironmentCloud("bearer"),
          {
            environmentId: ENVIRONMENT_ID,
            serverId: MCP_SERVER_BODY.server.id,
          },
          fence,
        ),
      ).resolves.toEqual({
        outcome: "refused",
        reason: "mcp_server_not_found",
      });
      expectMcpServerPreflight(fetchMock);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );
});

describe("a write without a rendered snapshot", () => {
  const actionSnapshot = {
    tools: {
      serverId: MCP_SERVER_BODY.server.id,
      updatedAt: "2026-12-12T00:00:00.000Z",
    },
    install: null,
  };
  const HELD_ITEM = {
    kind: "mcp_server",
    key: MCP_SERVER_BODY.server.name,
    os: null,
    value: {
      mcpServerId: MCP_SERVER_BODY.server.id,
      toolToggles: { claude: { search: true } },
    },
    revision: 3,
    updatedAt: 1,
    writtenBy: { source: "user", hostId: null, hostName: null },
  };

  function jsonFetch(
    body: unknown,
    servers: readonly unknown[],
  ): Mock<typeof fetch> {
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) =>
      init?.method === "GET" && String(_input) === MCP_SERVERS_URL
        ? Response.json({ servers })
        : Response.json(body),
    );
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  /** authn holding `items` as `mcp_server` items; every write succeeds. */
  function itemsFetch(
    items: readonly unknown[],
    servers: readonly unknown[],
  ): Mock<typeof fetch> {
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) =>
      init?.method === "GET"
        ? String(_input) === MCP_SERVERS_URL
          ? Response.json({ servers })
          : Response.json({ items })
        : Response.json(MCP_SERVER_BODY),
    );
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  function putRequest(
    serverId: string | null,
    credential: EnvironmentConfigurationMcpServerPutRequestV11["credential"],
  ): EnvironmentConfigurationMcpServerPutRequestV11 {
    return {
      environmentId: ENVIRONMENT_ID,
      serverId,
      name: MCP_SERVER_BODY.server.name,
      transport: "http",
      url: MCP_SERVER_BODY.server.url,
      command: null,
      args: [],
      env: [],
      toolToggles: { claude: { search: true } },
      offFor: [],
      credential,
    };
  }

  it("sends the released OAuth create body with the catalogue alone", async () => {
    const fetchMock = jsonFetch(MCP_SERVER_BODY, [MCP_SERVER_BODY.server]);

    await createConfigurationOAuthMcpServer(
      createEnvironmentCloud("bearer"),
      ENVIRONMENT_ID,
      "docs",
      "https://docs.example.test/mcp",
      "linear",
      null,
    );

    expect(sentBody(fetchMock, "POST", `${ENVIRONMENT_URL}/mcp-servers`)).toBe(
      '{"name":"docs","transport":"http","url":"https://docs.example.test/mcp","command":null,"args":[],"env":[],"toolToggles":{},"pat":null,"customHeaders":null,"oauth":true,"catalogueId":"linear"}',
    );
  });

  it("sends the released create body when a new server has no fence", async () => {
    const fetchMock = itemsFetch([], [MCP_SERVER_BODY.server]);

    await putConfigurationMcpServer(
      createEnvironmentCloud("bearer"),
      { ...putRequest(null, { kind: "none" }), toolToggles: {} },
      null,
      null,
    );

    expect(sentBody(fetchMock, "POST", `${ENVIRONMENT_URL}/mcp-servers`)).toBe(
      RELEASED_CREATE_BODY,
    );
  });

  it("sends the released edit body when the server holds no item", async () => {
    const fetchMock = itemsFetch([], [MCP_SERVER_BODY.server]);

    await putConfigurationMcpServer(
      createEnvironmentCloud("bearer"),
      putRequest(MCP_SERVER_BODY.server.id, { kind: "unchanged" }),
      null,
      null,
    );

    expect(sentBody(fetchMock, "PATCH", SERVER_URL)).toBe(
      '{"name":"docs","transport":"http","url":"https://docs.example.test/mcp","command":null,"args":[],"env":[]}',
    );
    expectMcpServerPreflight(fetchMock);
  });

  it("sends the released edit body when the server holds an item", async () => {
    const fetchMock = itemsFetch([HELD_ITEM], [MCP_SERVER_BODY.server]);

    await putConfigurationMcpServer(
      createEnvironmentCloud("bearer"),
      putRequest(MCP_SERVER_BODY.server.id, { kind: "unchanged" }),
      HELD_ITEM.revision,
      null,
    );

    expect(sentBody(fetchMock, "PATCH", SERVER_URL)).toBe(
      '{"name":"docs","transport":"http","url":"https://docs.example.test/mcp","command":null,"args":[],"env":[],"toolToggles":{"claude":{"search":true}},"item":{"key":"docs","value":{"mcpServerId":"server-1","toolToggles":{"claude":{"search":true}}},"revision":3,"retire":null}}',
    );
    expectMcpServerPreflight(fetchMock);
  });

  it("refuses an edit of a managed GitHub row after reading the existing item and before PATCH", async () => {
    const fetchMock = itemsFetch([HELD_ITEM], [MANAGED_GITHUB_SERVER]);

    await expect(
      putConfigurationMcpServer(
        createEnvironmentCloud("bearer"),
        putRequest(MCP_SERVER_BODY.server.id, { kind: "unchanged" }),
        HELD_ITEM.revision,
        null,
      ),
    ).resolves.toEqual({
      outcome: "refused",
      reason: "mcp_server_not_found",
      serverId: null,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      `${ENVIRONMENT_URL}/items?kind=mcp_server`,
    );
    expect(String(fetchMock.mock.calls[1]?.[0])).toBe(MCP_SERVERS_URL);
    expectMcpServerPreflight(fetchMock);
  });

  it("refuses OAuth connect and disconnect for a managed GitHub row before POST", async () => {
    const connectFetch = jsonFetch(
      { server: MCP_SERVER_BODY.server, authorizationUrl: null },
      [MANAGED_GITHUB_SERVER],
    );
    await expect(
      connectConfigurationMcpServer(
        createEnvironmentCloud("bearer"),
        ENVIRONMENT_ID,
        MCP_SERVER_BODY.server.id,
        null,
      ),
    ).resolves.toEqual({
      authorizationUrl: null,
      reason: "mcp_server_not_found",
    });
    expect(connectFetch).toHaveBeenCalledTimes(1);
    expectMcpServerPreflight(connectFetch);

    const disconnectFetch = jsonFetch(MCP_SERVER_BODY, [MANAGED_GITHUB_SERVER]);
    await expect(
      disconnectConfigurationMcpServer(
        createEnvironmentCloud("bearer"),
        ENVIRONMENT_ID,
        MCP_SERVER_BODY.server.id,
        null,
      ),
    ).rejects.toMatchObject({
      kind: "invalid",
      message: "The settings request was refused.",
    });
    expect(disconnectFetch).toHaveBeenCalledTimes(1);
    expectMcpServerPreflight(disconnectFetch);
  });

  it("sends the released token body when a pat is saved without a fence", async () => {
    const fetchMock = itemsFetch([], [MCP_SERVER_BODY.server]);

    await putConfigurationMcpServer(
      createEnvironmentCloud("bearer"),
      putRequest(MCP_SERVER_BODY.server.id, { kind: "pat", pat: "ghp_token" }),
      null,
      null,
    );

    expect(sentBody(fetchMock, "PATCH", SERVER_URL)).toBe(
      '{"name":"docs","transport":"http","url":"https://docs.example.test/mcp","command":null,"args":[],"env":[],"pat":"ghp_token","customHeaders":null}',
    );
  });

  it("sends an empty JSON object when connect has no snapshot", async () => {
    const fetchMock = jsonFetch(
      { server: MCP_SERVER_BODY.server, authorizationUrl: null },
      [MCP_SERVER_BODY.server],
    );

    await connectConfigurationMcpServer(
      createEnvironmentCloud("bearer"),
      ENVIRONMENT_ID,
      MCP_SERVER_BODY.server.id,
      null,
    );

    expect(sentBody(fetchMock, "POST", `${SERVER_URL}/connect`)).toBe("{}");
    expectMcpServerPreflight(fetchMock);
  });

  it("sends the rendered snapshot when connect has one", async () => {
    const fetchMock = jsonFetch(
      { server: MCP_SERVER_BODY.server, authorizationUrl: null },
      [MCP_SERVER_BODY.server],
    );

    await connectConfigurationMcpServer(
      createEnvironmentCloud("bearer"),
      ENVIRONMENT_ID,
      MCP_SERVER_BODY.server.id,
      { catalogueId: "linear", actionSnapshot },
    );

    expect(
      JSON.parse(String(sentBody(fetchMock, "POST", `${SERVER_URL}/connect`))),
    ).toEqual({ catalogueId: "linear", actionSnapshot });
    expectMcpServerPreflight(fetchMock);
  });

  it("sends an empty JSON object when disconnect has no snapshot", async () => {
    const fetchMock = jsonFetch(MCP_SERVER_BODY, [MCP_SERVER_BODY.server]);

    await disconnectConfigurationMcpServer(
      createEnvironmentCloud("bearer"),
      ENVIRONMENT_ID,
      MCP_SERVER_BODY.server.id,
      null,
    );

    expect(sentBody(fetchMock, "POST", `${SERVER_URL}/disconnect`)).toBe("{}");
    expectMcpServerPreflight(fetchMock);
  });

  it("sends the rendered snapshot when disconnect has one", async () => {
    const fetchMock = jsonFetch(MCP_SERVER_BODY, [MCP_SERVER_BODY.server]);

    await disconnectConfigurationMcpServer(
      createEnvironmentCloud("bearer"),
      ENVIRONMENT_ID,
      MCP_SERVER_BODY.server.id,
      { catalogueId: "linear", actionSnapshot },
    );

    expect(
      JSON.parse(
        String(sentBody(fetchMock, "POST", `${SERVER_URL}/disconnect`)),
      ),
    ).toEqual({ catalogueId: "linear", actionSnapshot });
    expectMcpServerPreflight(fetchMock);
  });
});
