import { describe, expect, it } from "vitest";
import { z } from "zod";
import { connectorKey } from "@traycer/protocol/environment/custom-connector-requests";
import {
  deleteConfigurationItem,
  listConfigurationMcpServers,
  readConnectorSecrets,
  putConfigurationItem,
  setConfigurationMcpServerEnabled,
  type RenderedMcpServerFence,
} from "../configuration-settings";
import { saveCustomConnector } from "../configuration-custom-connectors";
import { listMcpServerNames } from "../host-overrides";
import {
  SETTINGS_REFUSED_MESSAGE,
  type EnvironmentCloud,
  type EnvironmentTransport,
  type EnvironmentTransportRequest,
} from "../environment-cloud";
import {
  createEnvironmentCloud,
  MANAGED_GITHUB_SERVER,
  MCP_SERVER_BODY,
} from "./environment-cloud-test-support";

const GITHUB_CONNECT_REQUIRED_MESSAGE = "Connect GitHub in Connectors.";
const FENCE: RenderedMcpServerFence = {
  catalogueId: "github",
  actionSnapshot: { tools: null, install: null },
};
const ENVIRONMENT_ID = "env-1";
const SERVER_ID = MCP_SERVER_BODY.server.id;
const ITEM_KEY = MCP_SERVER_BODY.server.name;
const ITEMS_PATH = `/api/v3/environments/${ENVIRONMENT_ID}/items`;
const SERVER_PATH = `/api/v3/environments/${ENVIRONMENT_ID}/mcp-servers/${SERVER_ID}`;
const SERVERS_PATH = `/api/v3/environments/${ENVIRONMENT_ID}/mcp-servers`;

interface ItemRow {
  kind: string;
  key: string;
  os: null;
  value: {
    mcpServerId: string;
    toolToggles: Record<string, Record<string, boolean>>;
    offFor: string[];
  };
  revision: number;
  updatedAt: number;
  writtenBy: { source: string; hostId: null; hostName: null };
}

const deleteBodySchema = z.object({ key: z.string(), revision: z.number() });

function mcpServerRow(revision: number): ItemRow {
  return {
    kind: "mcp_server",
    key: ITEM_KEY,
    os: null,
    value: {
      mcpServerId: SERVER_ID,
      toolToggles: { claude: { search: true } },
      offFor: ["codex"],
    },
    revision,
    updatedAt: 1_000,
    writtenBy: { source: "test", hostId: null, hostName: null },
  };
}

function serverListTransport(
  requests: EnvironmentTransportRequest[],
  servers: readonly unknown[],
): EnvironmentTransport {
  return async (request) => {
    requests.push(request);
    const path = new URL(request.url).pathname;
    if (path === SERVERS_PATH) {
      return { status: 200, text: JSON.stringify({ servers }) };
    }
    if (path === ITEMS_PATH) {
      return { status: 200, text: JSON.stringify({ items: [] }) };
    }
    if (path === `/api/v3/environments/${ENVIRONMENT_ID}/secrets`) {
      return { status: 200, text: JSON.stringify({ secrets: [] }) };
    }
    return { status: 404, text: JSON.stringify({ code: "not_found" }) };
  };
}

describe("GitHub managed server reads and writes", () => {
  it("keeps the managed marker on the server-list result and reads it with the capability", async () => {
    const requests: EnvironmentTransportRequest[] = [];
    const cloud: EnvironmentCloud = {
      ...createEnvironmentCloud("bearer"),
      transport: serverListTransport(requests, [
        MANAGED_GITHUB_SERVER,
        { ...MCP_SERVER_BODY.server, id: "legacy", name: "legacy" },
      ]),
    };

    const listed = await listConfigurationMcpServers(cloud, ENVIRONMENT_ID);
    expect(listed.servers.map((server) => server.managedGithub)).toEqual([
      MANAGED_GITHUB_SERVER.managedGithub,
      undefined,
    ]);
    expect(requests).toHaveLength(2);
    expect(
      requests.find((request) => new URL(request.url).pathname === SERVERS_PATH)
        ?.headers["x-traycer-host-capabilities"],
    ).toBe("github-connect");
    expect(
      requests.some((request) =>
        new URL(request.url).pathname.endsWith("/connector-services"),
      ),
    ).toBe(false);
  });

  it("lists a server with a saved key without reading Secrets", async () => {
    const requests: EnvironmentTransportRequest[] = [];
    const server = MCP_SERVER_BODY.server;
    const cloud: EnvironmentCloud = {
      ...createEnvironmentCloud("bearer"),
      transport: serverListTransport(requests, [
        {
          ...server,
          credentials: {
            ...server.credentials,
            pat: { present: true, secretId: "s1" },
          },
        },
      ]),
    };
    const result = await listConfigurationMcpServers(cloud, ENVIRONMENT_ID);
    expect(result.servers[0]?.credential.secretId).toBe("s1");
    expect(
      requests.map((request) => new URL(request.url).pathname).sort(),
    ).toEqual([ITEMS_PATH, SERVERS_PATH]);
  });

  it("retains just the requested preview when older servers return the full list", async () => {
    const cloud: EnvironmentCloud = {
      ...createEnvironmentCloud("bearer"),
      transport: async (request) => {
        const url = new URL(request.url);
        expect(url.searchParams.get("view")).toBe("connector");
        expect(url.searchParams.get("secretId")).toBe("s1");
        return {
          status: 200,
          text: JSON.stringify({
            secrets: ["s1", "s2"].map((id) => ({
              id,
              name: "KEY",
              kind: "api_key",
              hosts: [],
              heldBy: [],
              protocol: "https",
              currentVersionId: "v",
              updatedAt: 1,
            })),
          }),
        };
      },
    };
    const preview = await readConnectorSecrets(cloud, ENVIRONMENT_ID, "s1");
    expect(preview.map((row) => row.secretId)).toEqual(["s1"]);
  });

  it("projects host MCP server names from the capability-qualified server list", async () => {
    const requests: EnvironmentTransportRequest[] = [];
    const cloud: EnvironmentCloud = {
      ...createEnvironmentCloud("bearer"),
      transport: serverListTransport(requests, [MANAGED_GITHUB_SERVER]),
    };

    await expect(listMcpServerNames(cloud, ENVIRONMENT_ID)).resolves.toEqual([
      {
        id: SERVER_ID,
        name: MCP_SERVER_BODY.server.name,
        oauthDisconnected: false,
      },
    ]);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.headers["x-traycer-host-capabilities"]).toBe(
      "github-connect",
    );
  });

  it("derives oauthDisconnected for disconnected, connected, own-headers, and own-token OAuth entries", async () => {
    const requests: EnvironmentTransportRequest[] = [];
    const base = MCP_SERVER_BODY.server;
    const cloud: EnvironmentCloud = {
      ...createEnvironmentCloud("bearer"),
      transport: serverListTransport(requests, [
        {
          ...base,
          id: "oauth-disconnected",
          name: "oauth-disconnected",
          status: "DISCONNECTED",
          authType: "OAUTH",
        },
        {
          ...base,
          id: "oauth-lapsed",
          name: "oauth-lapsed",
          status: "DISCONNECTED",
          authType: "OAUTH",
          credentials: {
            pat: { present: true, secretId: "relay-key" },
            customHeaders: { present: false, secretId: null },
            oauth: { present: true },
          },
        },
        {
          ...base,
          id: "oauth-connected",
          name: "oauth-connected",
          status: "CONNECTED",
          authType: "OAUTH",
          credentials: {
            pat: { present: true, secretId: "relay-key" },
            customHeaders: { present: false, secretId: null },
            oauth: { present: true },
          },
        },
        {
          ...base,
          id: "oauth-own-headers",
          name: "oauth-own-headers",
          status: "DISCONNECTED",
          authType: "OAUTH",
          credentials: {
            pat: { present: false, secretId: null },
            customHeaders: { present: true, secretId: null },
            oauth: { present: false },
          },
        },
        {
          ...base,
          id: "oauth-own-token",
          name: "oauth-own-token",
          status: "DISCONNECTED",
          authType: "OAUTH",
          credentials: {
            pat: { present: true, secretId: null },
            customHeaders: { present: false, secretId: null },
            oauth: { present: false },
          },
        },
      ]),
    };

    await expect(listMcpServerNames(cloud, ENVIRONMENT_ID)).resolves.toEqual([
      {
        id: "oauth-disconnected",
        name: "oauth-disconnected",
        oauthDisconnected: true,
      },
      { id: "oauth-lapsed", name: "oauth-lapsed", oauthDisconnected: true },
      {
        id: "oauth-connected",
        name: "oauth-connected",
        oauthDisconnected: false,
      },
      {
        id: "oauth-own-headers",
        name: "oauth-own-headers",
        oauthDisconnected: false,
      },
      {
        id: "oauth-own-token",
        name: "oauth-own-token",
        oauthDisconnected: false,
      },
    ]);
  });

  it("derives oauthDisconnected true for a suspended GitHub OAuth entry with a relay token, and false with custom headers", async () => {
    const requests: EnvironmentTransportRequest[] = [];
    const base = {
      ...MCP_SERVER_BODY.server,
      url: "https://api.githubcopilot.com/mcp/",
      status: "DISCONNECTED",
      authType: "OAUTH",
    };
    const cloud: EnvironmentCloud = {
      ...createEnvironmentCloud("bearer"),
      transport: serverListTransport(requests, [
        {
          ...base,
          id: "github-relay-only",
          name: "github-relay-only",
          credentials: {
            pat: { present: true, secretId: null },
            customHeaders: { present: false, secretId: null },
            oauth: { present: false },
          },
        },
        {
          ...base,
          id: "github-custom-headers",
          name: "github-custom-headers",
          credentials: {
            pat: { present: true, secretId: null },
            customHeaders: { present: true, secretId: null },
            oauth: { present: false },
          },
        },
      ]),
    };

    await expect(listMcpServerNames(cloud, ENVIRONMENT_ID)).resolves.toEqual([
      {
        id: "github-relay-only",
        name: "github-relay-only",
        oauthDisconnected: true,
      },
      {
        id: "github-custom-headers",
        name: "github-custom-headers",
        oauthDisconnected: false,
      },
    ]);
  });

  it("refuses enabling a managed server after checking an empty item list", async () => {
    const requests: EnvironmentTransportRequest[] = [];
    const cloud: EnvironmentCloud = {
      ...createEnvironmentCloud("bearer"),
      transport: serverListTransport(requests, [MANAGED_GITHUB_SERVER]),
    };

    await expect(
      setConfigurationMcpServerEnabled(
        cloud,
        { environmentId: ENVIRONMENT_ID, serverId: SERVER_ID, enabled: true },
        null,
      ),
    ).rejects.toMatchObject({
      name: "EnvironmentCloudError",
      kind: "refused",
      message: GITHUB_CONNECT_REQUIRED_MESSAGE,
    });
    expect(requests.map((request) => new URL(request.url).pathname)).toEqual([
      ITEMS_PATH,
      SERVERS_PATH,
    ]);
    expect(requests[1]?.headers["x-traycer-host-capabilities"]).toBe(
      "github-connect",
    );
    expect(requests.every((request) => request.method === "GET")).toBe(true);
  });

  it("saves a same-key managed switch with one unchanged item PUT", async () => {
    const requests: EnvironmentTransportRequest[] = [];
    const value = {
      mcpServerId: MANAGED_GITHUB_SERVER.id,
      toolToggles: { claude: { search: false } },
      offFor: ["codex"],
    };
    const cloud: EnvironmentCloud = {
      ...createEnvironmentCloud("bearer"),
      transport: async (request) => {
        requests.push(request);
        return {
          status: 200,
          text: JSON.stringify({ item: null, replayed: false, revision: 8 }),
        };
      },
    };

    await expect(
      putConfigurationItem(cloud, {
        environmentId: ENVIRONMENT_ID,
        kind: "mcp_server",
        key: MANAGED_GITHUB_SERVER.managedGithub.nativeKey,
        os: null,
        value,
        revision: 7,
        from: null,
      }),
    ).resolves.toEqual({
      outcome: "saved",
      revision: 8,
      refusedAt: null,
      movedTo: null,
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("PUT");
    expect(requests[0]?.url).toBe(
      `${cloud.authnBaseUrl}${ITEMS_PATH}/mcp_server`,
    );
    expect(requests[0]?.body).toEqual({
      key: MANAGED_GITHUB_SERVER.managedGithub.nativeKey,
      os: null,
      value,
      revision: 7,
      upload: null,
    });
  });

  const itemRefusals: readonly {
    readonly label: string;
    readonly method: "PUT" | "DELETE";
    readonly status: number;
    readonly code: string;
    readonly expectedKind: "refused" | "invalid";
    readonly message: string;
    readonly run: (cloud: EnvironmentCloud) => Promise<unknown>;
  }[] = [
    {
      label: "managed item PUT",
      method: "PUT",
      status: 409,
      code: "github_connect_required",
      expectedKind: "refused",
      message: GITHUB_CONNECT_REQUIRED_MESSAGE,
      run: (cloud) =>
        putConfigurationItem(cloud, {
          environmentId: ENVIRONMENT_ID,
          kind: "mcp_server",
          key: "docs",
          os: null,
          value: { mcpServerId: SERVER_ID, toolToggles: {} },
          revision: 3,
          from: null,
        }),
    },
    {
      label: "managed item DELETE",
      method: "DELETE",
      status: 409,
      code: "github_connect_required",
      expectedKind: "refused",
      message: GITHUB_CONNECT_REQUIRED_MESSAGE,
      run: (cloud) =>
        deleteConfigurationItem(cloud, {
          environmentId: ENVIRONMENT_ID,
          kind: "mcp_server",
          key: MANAGED_GITHUB_SERVER.managedGithub.nativeKey,
          os: null,
          revision: 3,
        }),
    },
    {
      label: "MCP item rename",
      method: "PUT",
      status: 400,
      code: "item_invalid",
      expectedKind: "invalid",
      message: SETTINGS_REFUSED_MESSAGE,
      run: (cloud) =>
        putConfigurationItem(cloud, {
          environmentId: ENVIRONMENT_ID,
          kind: "mcp_server",
          key: "renamed",
          os: null,
          value: { mcpServerId: SERVER_ID, toolToggles: {} },
          revision: 3,
          from: {
            key: MANAGED_GITHUB_SERVER.managedGithub.nativeKey,
            os: null,
            revision: 2,
          },
        }),
    },
  ];

  it.each(itemRefusals)("throws $expectedKind for $label", async (entry) => {
    const requests: EnvironmentTransportRequest[] = [];
    const cloud: EnvironmentCloud = {
      ...createEnvironmentCloud("bearer"),
      transport: async (request) => {
        requests.push(request);
        return {
          status: entry.status,
          text: JSON.stringify({ code: entry.code }),
        };
      },
    };

    await expect(entry.run(cloud)).rejects.toMatchObject({
      name: "EnvironmentCloudError",
      kind: entry.expectedKind,
      message: entry.message,
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe(entry.method);
    expect(requests[0]?.url).toBe(
      `${cloud.authnBaseUrl}${ITEMS_PATH}/mcp_server`,
    );
  });
});

describe("renaming an MCP server with aliased installation items", () => {
  it.each([false, true])(
    "uses the listed key and revision (key replaced: %s)",
    async (replaced) => {
      const alias = mcpServerRow(2);
      alias.key = "alpha";
      alias.value.mcpServerId = SERVER_ID.toUpperCase();
      const { rows, transport } = authnHolding(alias, () => undefined, false);
      rows.set(ITEM_KEY, mcpServerRow(3));
      const patches: unknown[] = [];
      const cloud: EnvironmentCloud = {
        ...createEnvironmentCloud("bearer"),
        transport: async (request) => {
          if (new URL(request.url).pathname === SERVERS_PATH)
            return {
              status: 200,
              text: JSON.stringify({ servers: [MCP_SERVER_BODY.server] }),
            };
          if (request.method === "PATCH") patches.push(request.body);
          return transport(request);
        },
      };
      const listed = await listConfigurationMcpServers(cloud, ENVIRONMENT_ID);
      const seen = listed.servers[0];
      expect(seen.item).toMatchObject({ key: "docs", revision: 3 });
      if (replaced) {
        rows.delete(ITEM_KEY);
        alias.revision = 3;
      }
      const result = await saveCustomConnector(cloud, {
        environmentId: ENVIRONMENT_ID,
        serverId: SERVER_ID,
        seen,
        definition: {
          name: "wiki",
          transport: "http",
          url: MCP_SERVER_BODY.server.url,
          command: null,
          args: [],
        },
        credential: {},
        awaitsSignIn: false,
        switchOn: false,
        fence: null,
      });
      if (replaced) {
        expect(result.reason).toBe("revision_conflict");
        expect(patches).toEqual([]);
        return;
      }
      expect(result.outcome).toBe("saved");
      expect(patches[0]).toMatchObject({
        item: {
          key: "wiki",
          revision: null,
          retire: { key: "docs", revision: 3 },
        },
      });
    },
  );
});

/**
 * A small in-memory authn: the `mcp_server` rows, a PATCH that applies
 * `onPatch` to them, and an item DELETE that checks the sent revision. With
 * `itemsReadFailsAfterPatch`, the item list answers 500 once the PATCH has landed.
 */
function authnHolding(
  initial: ItemRow,
  onPatch: (row: ItemRow) => void,
  itemsReadFailsAfterPatch: boolean,
): {
  readonly transport: EnvironmentTransport;
  readonly rows: Map<string, ItemRow>;
} {
  const rows = new Map<string, ItemRow>([[initial.key, initial]]);
  let patched = false;
  const answer = (status: number, body: unknown) => ({
    status,
    text: JSON.stringify(body),
  });
  const transport = async (request: EnvironmentTransportRequest) => {
    const url = new URL(request.url);
    if (
      request.method === "GET" &&
      url.pathname === ITEMS_PATH &&
      url.searchParams.get("kind") === "mcp_server"
    ) {
      if (patched && itemsReadFailsAfterPatch) {
        return answer(500, { code: "internal_error" });
      }
      return answer(200, { items: [...rows.values()] });
    }
    if (request.method === "PATCH" && url.pathname === SERVER_PATH) {
      patched = true;
      for (const row of rows.values()) onPatch(row);
      return answer(200, MCP_SERVER_BODY);
    }
    if (
      request.method === "DELETE" &&
      url.pathname === `${ITEMS_PATH}/mcp_server`
    ) {
      const sent = deleteBodySchema.parse(request.body);
      const row = rows.get(sent.key);
      if (row === undefined) {
        return answer(409, { code: "revision_conflict", current: null });
      }
      if (row.revision !== sent.revision) {
        return answer(409, { code: "revision_conflict", current: row });
      }
      rows.delete(sent.key);
      return answer(200, {
        item: null,
        replayed: false,
        revision: row.revision + 1,
      });
    }
    return answer(404, { code: "not_found" });
  };
  return { transport, rows };
}

async function switchOff(
  transport: EnvironmentTransport,
  fence: RenderedMcpServerFence | null,
) {
  return setConfigurationMcpServerEnabled(
    { ...createEnvironmentCloud("bearer"), transport },
    { environmentId: ENVIRONMENT_ID, serverId: SERVER_ID, enabled: false },
    fence,
  );
}

function fencedTransport(
  onPatch: () => {
    readonly status: number;
    readonly body: unknown;
  },
): {
  readonly transport: EnvironmentTransport;
  readonly requests: {
    readonly method: string;
    readonly path: string;
    readonly body: unknown;
  }[];
} {
  const requests: { method: string; path: string; body: unknown }[] = [];
  const answer = (status: number, body: unknown) => ({
    status,
    text: JSON.stringify(body),
  });
  const transport: EnvironmentTransport = async (request) => {
    const url = new URL(request.url);
    requests.push({
      method: request.method,
      path: url.pathname,
      body: request.body,
    });
    if (
      request.method === "GET" &&
      url.pathname === ITEMS_PATH &&
      url.searchParams.get("kind") === "mcp_server"
    ) {
      return answer(200, { items: [mcpServerRow(3)] });
    }
    if (request.method === "PATCH" && url.pathname === SERVER_PATH) {
      const patched = onPatch();
      return answer(patched.status, patched.body);
    }
    if (
      request.method === "DELETE" &&
      url.pathname === `${ITEMS_PATH}/mcp_server`
    ) {
      return answer(200, { item: null, replayed: false, revision: 4 });
    }
    return answer(404, { code: "not_found" });
  };
  return { transport, requests };
}

describe("setConfigurationMcpServerEnabled switching on", () => {
  function authnNaming(heldKey: string | null) {
    const writes: EnvironmentTransportRequest[] = [];
    const transport: EnvironmentTransport = async (request) => {
      const path = new URL(request.url).pathname;
      if (request.method !== "GET") {
        writes.push(request);
        return { status: 200, text: JSON.stringify({}) };
      }
      if (path === SERVERS_PATH) {
        return {
          status: 200,
          text: JSON.stringify({
            servers: [{ ...MCP_SERVER_BODY.server, name: "Acme mcp" }],
          }),
        };
      }
      const other = {
        ...mcpServerRow(3),
        key: heldKey,
        value: { mcpServerId: "server-2", toolToggles: {}, offFor: [] },
      };
      return {
        status: 200,
        text: JSON.stringify({ items: heldKey === null ? [] : [other] }),
      };
    };
    const switchOn = () =>
      setConfigurationMcpServerEnabled(
        { ...createEnvironmentCloud("bearer"), transport },
        {
          environmentId: ENVIRONMENT_ID,
          serverId: SERVER_ID,
          enabled: true,
        },
        null,
      );
    return { switchOn, writes };
  }

  it("keys the item of a name with a space by its key", async () => {
    const { switchOn, writes } = authnNaming(null);
    await expect(switchOn()).resolves.toMatchObject({ outcome: "saved" });
    expect(writes.map(({ method, body }) => ({ method, body }))).toEqual([
      {
        method: "PUT",
        body: {
          key: "Acme-mcp",
          os: null,
          value: {
            mcpServerId: SERVER_ID,
            toolToggles: MCP_SERVER_BODY.server.toolToggles,
          },
          revision: null,
          upload: null,
        },
      },
    ]);
  });

  it.each(["Acme mcp", "Acme-mcp"])(
    "refuses while another connector's item is keyed %s",
    async (heldKey) => {
      const { switchOn, writes } = authnNaming(heldKey);
      await expect(switchOn()).resolves.toEqual({
        outcome: "refused",
        reason: "name_taken",
        itemWritten: null,
      });
      expect(writes).toEqual([]);
    },
  );
});

describe("setConfigurationMcpServerEnabled switching off", () => {
  it("removes the item when the PATCH marked it at a later revision", async () => {
    const { transport, rows } = authnHolding(
      mcpServerRow(3),
      (row) => {
        row.revision += 1;
      },
      false,
    );

    expect(await switchOff(transport, null)).toEqual({
      outcome: "saved",
      reason: null,
      itemWritten: { method: "DELETE", revision: 4 },
    });
    expect(rows.size).toBe(0);
  });

  it("refuses and keeps the item when the PATCH also changed its value", async () => {
    const { transport, rows } = authnHolding(
      mcpServerRow(3),
      (row) => {
        row.value.toolToggles = { claude: { search: false } };
        row.revision += 1;
      },
      false,
    );

    expect(await switchOff(transport, null)).toEqual({
      outcome: "refused",
      reason: "revision_conflict",
      itemWritten: null,
    });
    expect(rows.get(ITEM_KEY)?.revision).toBe(4);
  });

  it("removes the item when the PATCH left it alone", async () => {
    const { transport, rows } = authnHolding(
      mcpServerRow(3),
      () => undefined,
      false,
    );

    expect(await switchOff(transport, null)).toEqual({
      outcome: "saved",
      reason: null,
      itemWritten: { method: "DELETE", revision: 3 },
    });
    expect(rows.size).toBe(0);
  });

  it("removes the item with the held revision when the re-read after the PATCH fails", async () => {
    const { transport, rows } = authnHolding(
      mcpServerRow(3),
      () => undefined,
      true,
    );

    expect(await switchOff(transport, null)).toEqual({
      outcome: "saved",
      reason: null,
      itemWritten: { method: "DELETE", revision: 3 },
    });
    expect(rows.size).toBe(0);
  });
});

describe("setConfigurationMcpServerEnabled switching off aliases", () => {
  const serverName = "Acme mcp";
  const named = connectorKey(serverName);
  it.each([
    [named, serverName],
    [serverName, "alpha"],
    ["alpha", "beta"],
  ])(
    "keeps switches from %s and deletes each refreshed alias",
    async (key, otherKey) => {
      const other = mcpServerRow(2);
      other.key = otherKey;
      other.value.mcpServerId = SERVER_ID.toUpperCase();
      other.value.toolToggles = { claude: { search: false } };
      const selected = mcpServerRow(5);
      selected.key = key;
      const authn = authnHolding(
        other,
        (row) => {
          row.revision += 1;
        },
        false,
      );
      authn.rows.set(key, selected);
      const patches: unknown[] = [];
      const result = await switchOff(async (request) => {
        if (new URL(request.url).pathname === SERVERS_PATH) {
          return {
            status: 200,
            text: JSON.stringify({
              servers: [{ ...MCP_SERVER_BODY.server, name: serverName }],
            }),
          };
        }
        if (request.method === "PATCH") patches.push(request.body);
        return authn.transport(request);
      }, FENCE);
      expect(result).toEqual({
        outcome: "saved",
        reason: null,
        itemWritten: { method: "DELETE", revision: 6 },
      });
      expect(patches).toEqual([
        { toolToggles: selected.value.toolToggles, ...FENCE },
      ]);
      expect(authn.rows.size).toBe(0);
    },
  );

  it("refuses a newly seen alias before deleting any held aliases", async () => {
    const added = { ...mcpServerRow(8), key: "new-alias" };
    const { rows, transport } = authnHolding(
      mcpServerRow(3),
      () => {
        rows.set(added.key, added);
      },
      false,
    );
    expect(await switchOff(transport, FENCE)).toEqual({
      outcome: "refused",
      reason: "revision_conflict",
      itemWritten: null,
    });
    expect([...rows.keys()]).toEqual([ITEM_KEY, added.key]);
  });

  it("keeps the preferred tool switches when disabling is retried after a failed delete", async () => {
    const preferred = { ...mcpServerRow(3), key: named };
    const { rows, transport } = authnHolding(preferred, () => undefined, false);
    const other = { ...mcpServerRow(8), key: "second" };
    other.value.toolToggles = { claude: { search: false } };
    rows.set(other.key, other);
    const patches: unknown[] = [];
    let failed = false;
    const send: EnvironmentTransport = async (request) => {
      if (new URL(request.url).pathname === SERVERS_PATH) {
        return {
          status: 200,
          text: JSON.stringify({
            servers: [{ ...MCP_SERVER_BODY.server, name: serverName }],
          }),
        };
      }
      if (request.method === "PATCH") patches.push(request.body);
      if (
        !failed &&
        request.method === "DELETE" &&
        deleteBodySchema.parse(request.body).key === other.key
      ) {
        failed = true;
        return {
          status: 409,
          text: JSON.stringify({ code: "revision_conflict", current: other }),
        };
      }
      return transport(request);
    };
    expect(await switchOff(send, FENCE)).toMatchObject({ outcome: "refused" });
    expect(await switchOff(send, FENCE)).toMatchObject({ outcome: "saved" });
    expect(rows.size).toBe(0);
    expect(patches).toEqual(
      Array(2).fill({ toolToggles: preferred.value.toolToggles, ...FENCE }),
    );
  });

  it("keeps the held alias when another alias changed", async () => {
    const { rows, transport } = authnHolding(
      mcpServerRow(3),
      (row) => {
        if (row.key === "second") {
          row.revision += 1;
          row.value.offFor = [];
        }
      },
      false,
    );
    rows.set("second", { ...mcpServerRow(8), key: "second" });
    expect(await switchOff(transport, FENCE)).toEqual({
      outcome: "refused",
      reason: "revision_conflict",
      itemWritten: null,
    });
    expect([...rows.keys()]).toEqual([ITEM_KEY, "second"]);
  });
});

/** authn holding `items`, answering the switch's item PUT with `put`. */
function switchOnTransport(
  items: readonly ItemRow[],
  put: { readonly status: number; readonly body: unknown },
): EnvironmentTransport {
  return async (request) => {
    const path = new URL(request.url).pathname;
    if (request.method === "PUT") {
      return { status: put.status, text: JSON.stringify(put.body) };
    }
    if (path === ITEMS_PATH) {
      return { status: 200, text: JSON.stringify({ items }) };
    }
    return {
      status: 200,
      text: JSON.stringify({ servers: [MCP_SERVER_BODY.server] }),
    };
  };
}

describe("setConfigurationMcpServerEnabled switching on", () => {
  const STORED = {
    status: 200,
    body: { item: mcpServerRow(9), replayed: false, revision: 9 },
  };

  function switchTo(enabled: boolean, transport: EnvironmentTransport) {
    return setConfigurationMcpServerEnabled(
      { ...createEnvironmentCloud("bearer"), transport },
      { environmentId: ENVIRONMENT_ID, serverId: SERVER_ID, enabled },
      null,
    );
  }

  it("says which revision the item it added moved the environment to", async () => {
    expect(await switchTo(true, switchOnTransport([], STORED))).toEqual({
      outcome: "saved",
      reason: null,
      itemWritten: { method: "PUT", movedTo: 9 },
    });
  });

  it.each([
    { label: "on already", enabled: true, items: [mcpServerRow(3)] },
    { label: "off already", enabled: false, items: [] },
  ])("writes no item for a server $label", async ({ enabled, items }) => {
    expect(await switchTo(enabled, switchOnTransport(items, STORED))).toEqual({
      outcome: "saved",
      reason: null,
      itemWritten: null,
    });
  });

  it("writes no item when another row took the name first", async () => {
    const taken = {
      status: 409,
      body: { code: "revision_conflict", current: mcpServerRow(3) },
    };

    expect(await switchTo(true, switchOnTransport([], taken))).toEqual({
      outcome: "refused",
      reason: "name_taken",
      itemWritten: null,
    });
  });
});

describe("setConfigurationMcpServerEnabled switching off with a fence", () => {
  it("sends the catalogue and rendered snapshot on the fenced server PATCH", async () => {
    const { transport, requests } = fencedTransport(() => ({
      status: 200,
      body: MCP_SERVER_BODY,
    }));

    const result = await switchOff(transport, FENCE);

    expect(result).toEqual({
      outcome: "saved",
      reason: null,
      itemWritten: { method: "DELETE", revision: 3 },
    });
    const patch = requests.find((row) => row.method === "PATCH");
    expect(patch?.body).toEqual({
      toolToggles: { claude: { search: true } },
      catalogueId: FENCE.catalogueId,
      actionSnapshot: FENCE.actionSnapshot,
    });
    expect(requests.some((row) => row.method === "DELETE")).toBe(true);
  });

  it("does not send the item DELETE when the fenced PATCH answers revision_conflict", async () => {
    const { transport, requests } = fencedTransport(() => ({
      status: 409,
      body: { code: "revision_conflict" },
    }));

    const result = await switchOff(transport, FENCE);

    expect(result).toEqual({
      outcome: "refused",
      reason: "revision_conflict",
      itemWritten: null,
    });
    expect(requests.some((row) => row.method === "DELETE")).toBe(false);
  });

  it("maps a managed PATCH refusal and stops before the item DELETE", async () => {
    const { transport, requests } = fencedTransport(() => ({
      status: 409,
      body: { code: "github_connect_required" },
    }));

    await expect(switchOff(transport, FENCE)).rejects.toMatchObject({
      name: "EnvironmentCloudError",
      kind: "refused",
      message: GITHUB_CONNECT_REQUIRED_MESSAGE,
    });
    expect(requests.map((request) => request.method)).toEqual(["GET", "PATCH"]);
    expect(requests[1]?.path).toBe(SERVER_PATH);
    expect(requests[1]?.body).toEqual({
      toolToggles: { claude: { search: true } },
      catalogueId: FENCE.catalogueId,
      actionSnapshot: FENCE.actionSnapshot,
    });
  });

  it("sends exactly the toolToggles body, byte for byte, when switched off without a fence", async () => {
    const { transport, requests } = fencedTransport(() => ({
      status: 200,
      body: MCP_SERVER_BODY,
    }));

    await switchOff(transport, null);

    const patch = requests.find((row) => row.method === "PATCH");
    expect(JSON.stringify(patch?.body)).toBe(
      '{"toolToggles":{"claude":{"search":true}}}',
    );
  });
});
