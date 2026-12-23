import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import {
  connectConfigurationMcpServer,
  createConfigurationOAuthMcpServer,
  deleteConfigurationMcpServer,
  disconnectConfigurationMcpServer,
  putConfigurationMcpServer,
} from "../configuration-settings";
import { ConnectorStartRefusal } from "../configuration-connectors";
import type { EnvironmentConfigurationMcpServerPutRequestV11 } from "@traycer/protocol/host/environment/configuration-contracts";
import {
  createEnvironmentCloud,
  MCP_SERVER_BODY,
} from "./environment-cloud-test-support";

const GITHUB_CONNECT_REQUIRED_MESSAGE = "Connect GitHub in Connectors.";

const ENVIRONMENT_ID = "env-1";
const ENVIRONMENT_URL = `https://authn.example.test/api/v3/environments/${ENVIRONMENT_ID}`;
const SERVER_URL = `${ENVIRONMENT_URL}/mcp-servers/${MCP_SERVER_BODY.server.id}`;

/** An authn with no `mcp_server` item, which refuses every item write. */
function stubAuthn(): Mock<typeof fetch> {
  const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
    if (init?.method === "GET") return Response.json({ items: [] });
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
    const fetchMock = stubAuthn();

    await deleteConfigurationMcpServer(
      createEnvironmentCloud("bearer"),
      {
        environmentId: ENVIRONMENT_ID,
        serverId: MCP_SERVER_BODY.server.id,
      },
      null,
    );

    expectServerRowDelete(fetchMock);
  });

  it("carries an empty JSON object when a new server's item write is refused", async () => {
    const fetchMock = stubAuthn();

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
    const fetchMock = stubAuthn();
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

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.lastCall ?? [];
    expect(url).toBe(SERVER_URL);
    expect(init?.method).toBe("DELETE");
    expect(JSON.parse(String(init?.body))).toEqual({
      catalogueId: "github",
      actionSnapshot,
    });
  });

  it("maps a managed delete refusal after the item read", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      if (init?.method === "GET") return Response.json({ items: [] });
      return Response.json(
        { code: "github_connect_required" },
        { status: 409 },
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      deleteConfigurationMcpServer(
        createEnvironmentCloud("bearer"),
        { environmentId: ENVIRONMENT_ID, serverId: MCP_SERVER_BODY.server.id },
        null,
      ),
    ).rejects.toMatchObject({
      name: "EnvironmentCloudError",
      kind: "refused",
      message: GITHUB_CONNECT_REQUIRED_MESSAGE,
    });
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([
      `${ENVIRONMENT_URL}/items?kind=mcp_server`,
      SERVER_URL,
    ]);
    expect(fetchMock.mock.calls[1]?.[1]?.method).toBe("DELETE");
    expect(fetchMock.mock.calls[1]?.[1]?.body).toBe("{}");
  });
});

it("throws the Atlassian catalogue refusal from its fenced POST", async () => {
  const atlassianConnect = vi.fn<typeof fetch>(async () =>
    Response.json({ code: "environment_not_found" }, { status: 404 }),
  );
  vi.stubGlobal("fetch", atlassianConnect);
  const atlassianResult = connectConfigurationMcpServer(
    createEnvironmentCloud("bearer"),
    ENVIRONMENT_ID,
    MCP_SERVER_BODY.server.id,
    {
      catalogueId: "atlassian",
      actionSnapshot: { tools: null, install: null },
    },
  );
  await expect(atlassianResult).rejects.toBeInstanceOf(ConnectorStartRefusal);
  await expect(atlassianResult).rejects.toMatchObject({
    code: "environment_not_found",
  });
  expect(atlassianConnect).toHaveBeenCalledTimes(1);
  expect(atlassianConnect.mock.calls[0]?.[1]?.method).toBe("POST");
  expect(String(atlassianConnect.mock.calls[0]?.[0])).toBe(
    `${SERVER_URL}/connect`,
  );
  expect(JSON.parse(String(atlassianConnect.mock.calls[0]?.[1]?.body))).toEqual(
    {
      catalogueId: "atlassian",
      actionSnapshot: { tools: null, install: null },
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

  function jsonFetch(body: unknown): Mock<typeof fetch> {
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json(body));
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  /** authn holding `items` as `mcp_server` items; every write succeeds. */
  function itemsFetch(items: readonly unknown[]): Mock<typeof fetch> {
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) =>
      init?.method === "GET"
        ? Response.json({ items })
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
    const fetchMock = jsonFetch(MCP_SERVER_BODY);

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
    const fetchMock = itemsFetch([]);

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
    const fetchMock = itemsFetch([]);

    await putConfigurationMcpServer(
      createEnvironmentCloud("bearer"),
      putRequest(MCP_SERVER_BODY.server.id, { kind: "unchanged" }),
      null,
      null,
    );

    expect(sentBody(fetchMock, "PATCH", SERVER_URL)).toBe(
      '{"name":"docs","transport":"http","url":"https://docs.example.test/mcp","command":null,"args":[],"env":[]}',
    );
  });

  it("sends the released edit body when the server holds an item", async () => {
    const fetchMock = itemsFetch([HELD_ITEM]);

    await putConfigurationMcpServer(
      createEnvironmentCloud("bearer"),
      putRequest(MCP_SERVER_BODY.server.id, { kind: "unchanged" }),
      HELD_ITEM.revision,
      null,
    );

    expect(sentBody(fetchMock, "PATCH", SERVER_URL)).toBe(
      '{"name":"docs","transport":"http","url":"https://docs.example.test/mcp","command":null,"args":[],"env":[],"toolToggles":{"claude":{"search":true}},"item":{"key":"docs","value":{"mcpServerId":"server-1","toolToggles":{"claude":{"search":true}}},"revision":3,"retire":null}}',
    );
  });

  it("maps a managed edit refusal from the server PATCH", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) =>
      init?.method === "GET"
        ? Response.json({ items: [] })
        : Response.json({ code: "github_connect_required" }, { status: 409 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      putConfigurationMcpServer(
        createEnvironmentCloud("bearer"),
        putRequest(MCP_SERVER_BODY.server.id, { kind: "unchanged" }),
        null,
        null,
      ),
    ).rejects.toMatchObject({
      name: "EnvironmentCloudError",
      kind: "refused",
      message: GITHUB_CONNECT_REQUIRED_MESSAGE,
    });
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([
      `${ENVIRONMENT_URL}/items?kind=mcp_server`,
      SERVER_URL,
    ]);
    expect(fetchMock.mock.calls.map(([, init]) => init?.method)).toEqual([
      "GET",
      "PATCH",
    ]);
    expect(fetchMock.mock.calls[1]?.[1]?.body).toBe(
      '{"name":"docs","transport":"http","url":"https://docs.example.test/mcp","command":null,"args":[],"env":[]}',
    );
  });

  it("returns an item_invalid refusal for a non-GitHub edit", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) =>
      init?.method === "GET"
        ? Response.json({ items: [] })
        : Response.json({ code: "item_invalid" }, { status: 400 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      putConfigurationMcpServer(
        createEnvironmentCloud("bearer"),
        putRequest(MCP_SERVER_BODY.server.id, { kind: "unchanged" }),
        null,
        null,
      ),
    ).resolves.toEqual({
      outcome: "refused",
      reason: "item_invalid",
      serverId: null,
    });
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([
      `${ENVIRONMENT_URL}/items?kind=mcp_server`,
      SERVER_URL,
    ]);
    expect(fetchMock.mock.calls.map(([, init]) => init?.method)).toEqual([
      "GET",
      "PATCH",
    ]);
  });

  it("maps a managed connect refusal", async () => {
    const connectFetch = vi.fn<typeof fetch>(async () =>
      Response.json({ code: "github_connect_required" }, { status: 409 }),
    );
    vi.stubGlobal("fetch", connectFetch);

    await expect(
      connectConfigurationMcpServer(
        createEnvironmentCloud("bearer"),
        ENVIRONMENT_ID,
        MCP_SERVER_BODY.server.id,
        null,
      ),
    ).rejects.toMatchObject({
      name: "EnvironmentCloudError",
      kind: "refused",
      message: GITHUB_CONNECT_REQUIRED_MESSAGE,
    });
    expect(connectFetch).toHaveBeenCalledTimes(1);
    expect(connectFetch.mock.calls[0]?.[1]?.method).toBe("POST");
    expect(String(connectFetch.mock.calls[0]?.[0])).toBe(
      `${SERVER_URL}/connect`,
    );
  });

  it("maps a managed disconnect refusal to the GitHub Connect guidance", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      Response.json({ code: "github_connect_required" }, { status: 409 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      disconnectConfigurationMcpServer(
        createEnvironmentCloud("bearer"),
        ENVIRONMENT_ID,
        MCP_SERVER_BODY.server.id,
        null,
      ),
    ).rejects.toMatchObject({
      name: "EnvironmentCloudError",
      kind: "refused",
      message: GITHUB_CONNECT_REQUIRED_MESSAGE,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe("POST");
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      `${SERVER_URL}/disconnect`,
    );
  });

  it("sends the released token body when a pat is saved without a fence", async () => {
    const fetchMock = itemsFetch([]);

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
    const fetchMock = jsonFetch({
      server: MCP_SERVER_BODY.server,
      authorizationUrl: null,
    });

    await connectConfigurationMcpServer(
      createEnvironmentCloud("bearer"),
      ENVIRONMENT_ID,
      MCP_SERVER_BODY.server.id,
      null,
    );

    expect(sentBody(fetchMock, "POST", `${SERVER_URL}/connect`)).toBe("{}");
  });

  it("sends the rendered snapshot when connect has one", async () => {
    const fetchMock = jsonFetch({
      server: MCP_SERVER_BODY.server,
      authorizationUrl: null,
    });

    await connectConfigurationMcpServer(
      createEnvironmentCloud("bearer"),
      ENVIRONMENT_ID,
      MCP_SERVER_BODY.server.id,
      { catalogueId: "linear", actionSnapshot },
    );

    expect(
      JSON.parse(String(sentBody(fetchMock, "POST", `${SERVER_URL}/connect`))),
    ).toEqual({ catalogueId: "linear", actionSnapshot });
  });

  it("sends an empty JSON object when disconnect has no snapshot", async () => {
    const fetchMock = jsonFetch(MCP_SERVER_BODY);

    await disconnectConfigurationMcpServer(
      createEnvironmentCloud("bearer"),
      ENVIRONMENT_ID,
      MCP_SERVER_BODY.server.id,
      null,
    );

    expect(sentBody(fetchMock, "POST", `${SERVER_URL}/disconnect`)).toBe("{}");
  });

  it("sends the rendered snapshot when disconnect has one", async () => {
    const fetchMock = jsonFetch(MCP_SERVER_BODY);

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
  });
});
