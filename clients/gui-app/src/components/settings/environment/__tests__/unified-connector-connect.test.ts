import "../../../../../__tests__/test-browser-apis";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import type { ConnectorServiceActionSnapshot } from "@traycer/protocol/environment/connector-installs";
import type {
  EnvironmentCloud,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import {
  bindUnifiedConnectorConnectRuntime,
  connectUnifiedConnectorService,
  type UnifiedConnectorConnectRuntime,
} from "../unified-connector-connect";
import type { UnifiedConnectorConnectInput } from "@/components/chat/segments/connector-proposal-connect";
import type { ConnectorHandoff } from "@/hooks/environment/use-direct-connector-action";
import { githubRow } from "./environment-connectors-support";

const ENVIRONMENT_ID = "env-connectors";
const VIEWER_ID = "user-1";
const SERVER_ID = "11111111-1111-4111-8111-111111111111";
const SERVICES_PATH = `/api/v3/environments/${ENVIRONMENT_ID}/connector-services`;
const SLACK_START_PATH = `/api/v3/environments/${ENVIRONMENT_ID}/connector-installs/slack/start`;
const CONNECT_PATH = `/api/v3/environments/${ENVIRONMENT_ID}/mcp-servers/${SERVER_ID}/connect`;

const SNAPSHOT = {
  tools: { serverId: SERVER_ID, updatedAt: "2026-12-12T00:00:00.000Z" },
  install: null,
};
const ABSENT_SNAPSHOT = { tools: null, install: null };
const CREATED_SNAPSHOT = {
  tools: { serverId: SERVER_ID, updatedAt: "2026-12-12T00:01:00.000Z" },
  install: null,
};
const NEWER_SNAPSHOT = {
  tools: { serverId: SERVER_ID, updatedAt: "2026-12-12T00:02:00.000Z" },
  install: null,
};
const MCP_SERVERS_PATH = `/api/v3/environments/${ENVIRONMENT_ID}/mcp-servers`;
const ITEMS_PATH = `/api/v3/environments/${ENVIRONMENT_ID}/items`;
const SECRETS_PATH = `/api/v3/environments/${ENVIRONMENT_ID}/secrets`;

function slackRow(): unknown {
  return {
    catalogueId: "slack",
    tools: null,
    events: { status: "disconnected", installs: [] },
    actionSnapshot: { tools: null, install: null },
  };
}

function notionRow(): unknown {
  return {
    catalogueId: "notion",
    tools: { status: "disconnected", serverId: SERVER_ID },
    events: null,
    actionSnapshot: SNAPSHOT,
  };
}

function mcpServer(): unknown {
  return {
    id: SERVER_ID,
    name: "notion",
    transport: "http",
    url: "https://mcp.notion.com/mcp",
    command: null,
    args: [],
    env: [],
    toolToggles: {},
    status: "DISCONNECTED",
    authType: "OAUTH",
    credentials: {
      pat: { present: false, secretId: null },
      customHeaders: { present: false, secretId: null },
      oauth: { present: false },
    },
  };
}

interface RecordedRequest {
  readonly path: string;
  readonly method: string;
  readonly body: unknown;
}

function cloudFor(
  answer: (request: RecordedRequest) => {
    readonly status: number;
    readonly body: unknown;
  },
  trace: string[],
): EnvironmentCloud {
  return {
    authnBaseUrl: "https://authn.example.test",
    bearer: { kind: "cloud", getBearerToken: () => "steady" },
    onOriginSignIn: () => true,
    transport: (request: EnvironmentTransportRequest) => {
      const path = new URL(request.url).pathname;
      const recorded = { path, method: request.method, body: request.body };
      trace.push(`${request.method} ${path}`);
      const next = answer(recorded);
      return Promise.resolve({
        status: next.status,
        text: JSON.stringify(next.body),
      });
    },
  };
}

function runtimeFor(
  cloud: EnvironmentCloud,
  trace: string[],
): UnifiedConnectorConnectRuntime {
  return {
    cloud: () => cloud,
    openLink: (url) => {
      trace.push(`open ${url}`);
      return Promise.resolve();
    },
    stillCurrent: () => true,
    invalidate: () => undefined,
    invalidateBotConnectorSettings: () => undefined,
    watchReturn: () => undefined,
  };
}

/** The capture's own origin. The rollback reads its sign-in and nothing else. */
function capturedOrigin(): EnvironmentCloud {
  return {
    authnBaseUrl: "https://authn.example.test",
    bearer: { kind: "cloud", getBearerToken: () => "steady" },
    onOriginSignIn: () => true,
    transport: () =>
      Promise.reject(new Error("the captured read sends no request")),
  };
}

function renderedInput(
  catalogueId: string,
  actionSnapshot: ConnectorServiceActionSnapshot,
  current: () => boolean,
  lifetime: () => boolean,
): UnifiedConnectorConnectInput {
  const client = new QueryClient();
  const queryKey: readonly unknown[] = [
    "environment",
    "connector-services",
    ENVIRONMENT_ID,
    VIEWER_ID,
  ];
  const query = client.getQueryCache().build(client, {
    queryKey,
    queryFn: (): Promise<unknown> => Promise.resolve(null),
  });
  return {
    environmentId: ENVIRONMENT_ID,
    catalogueId,
    current,
    lifetime,
    actionSnapshot,
    captured: {
      client,
      auth: {
        currentAuthEra: () => ({ identity: null, credentialGeneration: 0 }),
      },
      cloud: capturedOrigin(),
      answer: {
        environmentId: ENVIRONMENT_ID,
        viewerId: VIEWER_ID,
        authInstance: 1,
        generation: 1,
        authzEpoch: 0,
        authorized: true,
        sequence: 1,
      },
      query,
    },
  };
}

function sentryRow(): unknown {
  return {
    catalogueId: "sentry",
    tools: null,
    events: { status: "disconnected", installs: [] },
    actionSnapshot: ABSENT_SNAPSHOT,
  };
}

function absentNotionRow(): unknown {
  return {
    catalogueId: "notion",
    tools: { status: "disconnected", serverId: null },
    events: null,
    actionSnapshot: ABSENT_SNAPSHOT,
  };
}

function createdNotionRow(snapshot: ConnectorServiceActionSnapshot): unknown {
  return {
    catalogueId: "notion",
    tools: {
      status: "disconnected",
      serverId: snapshot.tools?.serverId ?? null,
    },
    events: null,
    actionSnapshot: snapshot,
  };
}

function listedServers(
  request: RecordedRequest,
  servers: readonly unknown[],
): {
  readonly status: number;
  readonly body: unknown;
} | null {
  if (request.method !== "GET") return null;
  if (request.path === MCP_SERVERS_PATH) {
    return { status: 200, body: { servers } };
  }
  if (request.path === ITEMS_PATH) return { status: 200, body: { items: [] } };
  if (request.path === SECRETS_PATH) {
    return { status: 200, body: { secrets: [], removed: [] } };
  }
  return null;
}

/** The list a press that creates the server reads: the created server appears after the POST. */
function listedOrNull(request: RecordedRequest, trace: readonly string[]) {
  const created = trace.includes(`POST ${MCP_SERVERS_PATH}`);
  return listedServers(request, created ? [mcpServer()] : []);
}

/** The list a press on an existing, non-managed server reads. */
function listedExistingOrNull(request: RecordedRequest) {
  return listedServers(request, [mcpServer()]);
}

/** The one hand-off a watch was registered with, for this environment. */
function registeredHandoff(
  watch: Mock<UnifiedConnectorConnectRuntime["watchReturn"]>,
): ConnectorHandoff {
  const call = watch.mock.calls.at(0);
  if (call === undefined) throw new Error("no return watch was registered");
  expect(call[0]).toBe(ENVIRONMENT_ID);
  expect(typeof call[1].lifetime).toBe("function");
  return call[1];
}

interface BotRefreshSpies {
  readonly watchReturn: Mock<UnifiedConnectorConnectRuntime["watchReturn"]>;
  readonly invalidateBotConnectorSettings: Mock<
    UnifiedConnectorConnectRuntime["invalidateBotConnectorSettings"]
  >;
}

/** The runtime with bot-read refresh and the return watch recorded into `trace`. */
function bindRecordingRuntime(
  cloud: EnvironmentCloud,
  trace: string[],
): BotRefreshSpies {
  const watchReturn = vi.fn<UnifiedConnectorConnectRuntime["watchReturn"]>(
    () => {
      trace.push("watch");
    },
  );
  const invalidateBotConnectorSettings = vi.fn<
    UnifiedConnectorConnectRuntime["invalidateBotConnectorSettings"]
  >(() => {
    trace.push("bot refresh");
  });
  unbind = bindUnifiedConnectorConnectRuntime(() => ({
    ...runtimeFor(cloud, trace),
    watchReturn,
    invalidateBotConnectorSettings,
  }));
  return { watchReturn, invalidateBotConnectorSettings };
}

let unbind: (() => void) | null = null;

afterEach(() => {
  unbind?.();
  unbind = null;
});

describe("connectUnifiedConnectorService", () => {
  it("checks the rendered answer before the list, the start, and the browser handoff", async () => {
    const trace: string[] = [];
    const cloud = cloudFor((request) => {
      if (request.path === SERVICES_PATH && request.method === "GET") {
        return { status: 200, body: { connectors: [slackRow()] } };
      }
      if (request.path === SLACK_START_PATH && request.method === "POST") {
        expect(request.body).toEqual({
          actionSnapshot: { tools: null, install: null },
        });
        return {
          status: 200,
          body: { url: "https://slack.com/oauth/v2/authorize?client_id=1" },
        };
      }
      return { status: 500, body: {} };
    }, trace);
    unbind = bindUnifiedConnectorConnectRuntime(() => runtimeFor(cloud, trace));

    await connectUnifiedConnectorService(
      renderedInput(
        "slack",
        ABSENT_SNAPSHOT,
        () => {
          trace.push("current");
          return true;
        },
        () => {
          trace.push("lifetime");
          return true;
        },
      ),
    );

    expect(trace).toEqual([
      "current",
      "lifetime",
      "current",
      `GET ${SERVICES_PATH}`,
      "current",
      `POST ${SLACK_START_PATH}`,
      "lifetime",
      "lifetime",
      "lifetime",
      "open https://slack.com/oauth/v2/authorize?client_id=1",
    ]);
  });

  it("does not open the browser after the transcript computer moves", async () => {
    const trace: string[] = [];
    let checks = 0;
    const cloud = cloudFor((request) => {
      if (request.path === SERVICES_PATH) {
        return { status: 200, body: { connectors: [slackRow()] } };
      }
      return {
        status: 200,
        body: { url: "https://slack.com/oauth/v2/authorize?client_id=1" },
      };
    }, trace);
    unbind = bindUnifiedConnectorConnectRuntime(() => runtimeFor(cloud, trace));

    await expect(
      connectUnifiedConnectorService(
        renderedInput(
          "slack",
          ABSENT_SNAPSHOT,
          () => true,
          () => {
            checks += 1;
            return checks < 4;
          },
        ),
      ),
    ).rejects.toMatchObject({ kind: "no_response" });
    expect(trace).toEqual([`GET ${SERVICES_PATH}`, `POST ${SLACK_START_PATH}`]);
  });

  it("does not start the install after the captured sign-in changes", async () => {
    const trace: string[] = [];
    let checks = 0;
    const cloud = cloudFor((request) => {
      if (request.path === SERVICES_PATH) {
        return { status: 200, body: { connectors: [slackRow()] } };
      }
      return {
        status: 200,
        body: { url: "https://slack.com/oauth/v2/authorize?client_id=1" },
      };
    }, trace);
    unbind = bindUnifiedConnectorConnectRuntime(() => runtimeFor(cloud, trace));

    await expect(
      connectUnifiedConnectorService(
        renderedInput(
          "slack",
          ABSENT_SNAPSHOT,
          () => {
            checks += 1;
            return checks < 3;
          },
          () => true,
        ),
      ),
    ).rejects.toMatchObject({ kind: "no_response" });
    expect(trace).toEqual([`GET ${SERVICES_PATH}`]);
  });

  it("keeps the captured sign-in when a later sample would refuse", async () => {
    const trace: string[] = [];
    const reads: string[] = [];
    const cloud = cloudFor((request) => {
      if (request.path === SERVICES_PATH && request.method === "GET") {
        return { status: 200, body: { connectors: [slackRow()] } };
      }
      if (request.path === SLACK_START_PATH && request.method === "POST") {
        return {
          status: 200,
          body: { url: "https://slack.com/oauth/v2/authorize?client_id=1" },
        };
      }
      return { status: 500, body: {} };
    }, trace);
    const runtime = runtimeFor(cloud, trace);
    unbind = bindUnifiedConnectorConnectRuntime(() => ({
      ...runtime,
      cloud: () => {
        reads.push("cloud");
        return cloud;
      },
      stillCurrent: () => {
        reads.push("still");
        return false;
      },
    }));

    await connectUnifiedConnectorService(
      renderedInput(
        "slack",
        ABSENT_SNAPSHOT,
        () => true,
        () => true,
      ),
    );

    expect(reads).toEqual(["cloud"]);
    expect(trace).toEqual([
      `GET ${SERVICES_PATH}`,
      `POST ${SLACK_START_PATH}`,
      "open https://slack.com/oauth/v2/authorize?client_id=1",
    ]);
  });

  it("sends nothing when the rendered answer is already gone", async () => {
    const trace: string[] = [];
    const cloud = cloudFor(() => ({ status: 500, body: {} }), trace);
    unbind = bindUnifiedConnectorConnectRuntime(() => runtimeFor(cloud, trace));
    await expect(
      connectUnifiedConnectorService(
        renderedInput(
          "slack",
          ABSENT_SNAPSHOT,
          () => false,
          () => true,
        ),
      ),
    ).rejects.toMatchObject({ kind: "no_response" });
    expect(trace).toEqual([]);
  });

  it("rethrows a removed environment and does not start the install", async () => {
    const trace: string[] = [];
    const client = new QueryClient();
    const otherKey = [
      "environment",
      "connector-services",
      "other-env",
      VIEWER_ID,
    ] as const;
    client.setQueryData(otherKey, { connected: true });
    const cloud = cloudFor(
      () => ({ status: 404, body: { code: "environment_not_found" } }),
      trace,
    );
    unbind = bindUnifiedConnectorConnectRuntime(() => runtimeFor(cloud, trace));

    await expect(
      connectUnifiedConnectorService(
        renderedInput(
          "slack",
          ABSENT_SNAPSHOT,
          () => true,
          () => true,
        ),
      ),
    ).rejects.toMatchObject({
      kind: "not_readable",
      message: "Could not read connectors.",
    });
    expect(client.getQueryData(otherKey)).toEqual({ connected: true });
    expect(trace).toEqual([`GET ${SERVICES_PATH}`]);
  });

  it("does not open when invalidation retires the rendered answer", async () => {
    const trace: string[] = [];
    let open = true;
    const cloud = cloudFor((request) => {
      if (request.path === SERVICES_PATH) {
        return { status: 200, body: { connectors: [slackRow()] } };
      }
      return {
        status: 200,
        body: { url: "https://slack.com/oauth/v2/authorize?client_id=1" },
      };
    }, trace);
    const runtime = runtimeFor(cloud, trace);
    unbind = bindUnifiedConnectorConnectRuntime(() => ({
      ...runtime,
      invalidate: () => {
        open = false;
      },
    }));

    await expect(
      connectUnifiedConnectorService(
        renderedInput(
          "slack",
          ABSENT_SNAPSHOT,
          () => true,
          () => open,
        ),
      ),
    ).rejects.toMatchObject({ kind: "no_response" });
    expect(trace).toEqual([`GET ${SERVICES_PATH}`, `POST ${SLACK_START_PATH}`]);
  });

  it("checks the rendered answer before a tools connect and its browser handoff", async () => {
    const trace: string[] = [];
    const cloud = cloudFor((request) => {
      const listed = listedExistingOrNull(request);
      if (listed !== null) return listed;
      if (request.path === SERVICES_PATH && request.method === "GET") {
        return { status: 200, body: { connectors: [notionRow()] } };
      }
      if (request.path === CONNECT_PATH && request.method === "POST") {
        expect(request.body).toEqual({
          catalogueId: "notion",
          actionSnapshot: SNAPSHOT,
        });
        return {
          status: 200,
          body: {
            server: mcpServer(),
            authorizationUrl: "https://mcp.notion.com/authorize",
          },
        };
      }
      return { status: 500, body: {} };
    }, trace);
    unbind = bindUnifiedConnectorConnectRuntime(() => runtimeFor(cloud, trace));

    await connectUnifiedConnectorService(
      renderedInput(
        "notion",
        SNAPSHOT,
        () => {
          trace.push("current");
          return true;
        },
        () => {
          trace.push("lifetime");
          return true;
        },
      ),
    );

    // The read of the server list is the server's own preflight; the rendered
    // answer is checked before the list, before the write and before the page.
    const listReads = [MCP_SERVERS_PATH, ITEMS_PATH, SECRETS_PATH].map(
      (path) => `GET ${path}`,
    );
    const write = trace.indexOf(`POST ${CONNECT_PATH}`);
    expect(trace.filter((line) => !listReads.includes(line))).toEqual([
      "current",
      "lifetime",
      "current",
      `GET ${SERVICES_PATH}`,
      "current",
      `POST ${CONNECT_PATH}`,
      "lifetime",
      "lifetime",
      "lifetime",
      "open https://mcp.notion.com/authorize",
    ]);
    expect(trace.indexOf(`GET ${MCP_SERVERS_PATH}`)).toBeGreaterThan(
      trace.indexOf(`GET ${SERVICES_PATH}`),
    );
    expect(trace.indexOf(`GET ${MCP_SERVERS_PATH}`)).toBeLessThan(write);
  });

  it("creates with the rendered absence snapshot and connects with the fresh row", async () => {
    const trace: string[] = [];
    const cloud = cloudFor((request) => {
      const listed = listedOrNull(request, trace);
      if (listed !== null) return listed;
      if (request.path === SERVICES_PATH && request.method === "GET") {
        const created = trace.some(
          (line) => line === `POST ${MCP_SERVERS_PATH}`,
        );
        return {
          status: 200,
          body: {
            connectors: [
              created ? createdNotionRow(CREATED_SNAPSHOT) : absentNotionRow(),
            ],
          },
        };
      }
      if (request.path === MCP_SERVERS_PATH && request.method === "POST") {
        expect(request.body).toMatchObject({
          catalogueId: "notion",
          actionSnapshot: ABSENT_SNAPSHOT,
        });
        return { status: 201, body: { server: mcpServer() } };
      }
      if (request.path === CONNECT_PATH && request.method === "POST") {
        expect(request.body).toEqual({
          catalogueId: "notion",
          actionSnapshot: CREATED_SNAPSHOT,
        });
        return {
          status: 200,
          body: {
            server: mcpServer(),
            authorizationUrl: "https://mcp.notion.com/authorize",
          },
        };
      }
      return { status: 500, body: {} };
    }, trace);
    unbind = bindUnifiedConnectorConnectRuntime(() => runtimeFor(cloud, trace));

    await connectUnifiedConnectorService(
      renderedInput(
        "notion",
        ABSENT_SNAPSHOT,
        () => true,
        () => true,
      ),
    );

    expect(trace.filter((line) => line.startsWith("POST"))).toEqual([
      `POST ${MCP_SERVERS_PATH}`,
      `POST ${CONNECT_PATH}`,
    ]);
  });

  it("reloads the captured query and does not connect when create conflicts", async () => {
    const trace: string[] = [];
    const input = renderedInput(
      "notion",
      ABSENT_SNAPSHOT,
      () => true,
      () => true,
    );
    const invalidate = vi.spyOn(input.captured.client, "invalidateQueries");
    const cloud = cloudFor((request) => {
      const listed = listedOrNull(request, trace);
      if (listed !== null) return listed;
      if (request.path === SERVICES_PATH) {
        return { status: 200, body: { connectors: [absentNotionRow()] } };
      }
      if (request.path === MCP_SERVERS_PATH && request.method === "POST") {
        return { status: 409, body: { code: "revision_conflict" } };
      }
      return { status: 500, body: {} };
    }, trace);
    unbind = bindUnifiedConnectorConnectRuntime(() => runtimeFor(cloud, trace));

    await expect(connectUnifiedConnectorService(input)).rejects.toMatchObject({
      kind: "no_response",
      message: "Couldn't connect. Try again.",
    });
    expect(trace.filter((line) => line.startsWith("POST"))).toEqual([
      `POST ${MCP_SERVERS_PATH}`,
    ]);
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: input.captured.query.queryKey,
    });
  });

  it("reloads and does not write when the rendered snapshot is another server", async () => {
    const trace: string[] = [];
    const input = renderedInput(
      "notion",
      ABSENT_SNAPSHOT,
      () => true,
      () => true,
    );
    const invalidate = vi.spyOn(input.captured.client, "invalidateQueries");
    const cloud = cloudFor((request) => {
      if (request.path === SERVICES_PATH && request.method === "GET") {
        return {
          status: 200,
          body: { connectors: [createdNotionRow(CREATED_SNAPSHOT)] },
        };
      }
      return { status: 500, body: {} };
    }, trace);
    unbind = bindUnifiedConnectorConnectRuntime(() => runtimeFor(cloud, trace));

    await expect(connectUnifiedConnectorService(input)).rejects.toMatchObject({
      kind: "no_response",
      message: "Couldn't connect. Try again.",
    });
    expect(trace.filter((line) => line.startsWith("POST"))).toEqual([]);
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: input.captured.query.queryKey,
    });
  });

  it("does not connect when the fresh row is a different server", async () => {
    const trace: string[] = [];
    const other: ConnectorServiceActionSnapshot = {
      tools: {
        serverId: "22222222-2222-4222-8222-222222222222",
        updatedAt: "2026-12-12T00:01:00.000Z",
      },
      install: null,
    };
    const cloud = cloudFor((request) => {
      const listed = listedOrNull(request, trace);
      if (listed !== null) return listed;
      if (request.path === SERVICES_PATH && request.method === "GET") {
        const created = trace.some(
          (line) => line === `POST ${MCP_SERVERS_PATH}`,
        );
        return {
          status: 200,
          body: {
            connectors: [created ? createdNotionRow(other) : absentNotionRow()],
          },
        };
      }
      if (request.path === MCP_SERVERS_PATH && request.method === "POST") {
        return { status: 201, body: { server: mcpServer() } };
      }
      return { status: 500, body: {} };
    }, trace);
    unbind = bindUnifiedConnectorConnectRuntime(() => runtimeFor(cloud, trace));

    await expect(
      connectUnifiedConnectorService(
        renderedInput(
          "notion",
          ABSENT_SNAPSHOT,
          () => true,
          () => true,
        ),
      ),
    ).rejects.toMatchObject({
      kind: "no_response",
      message: "Couldn't connect. Try again.",
    });
    expect(trace.filter((line) => line.startsWith("POST"))).toEqual([
      `POST ${MCP_SERVERS_PATH}`,
    ]);
  });

  it("does not connect when the rendered answer moves after create", async () => {
    const trace: string[] = [];
    let open = true;
    const cloud = cloudFor((request) => {
      const listed = listedOrNull(request, trace);
      if (listed !== null) return listed;
      if (request.path === SERVICES_PATH) {
        return { status: 200, body: { connectors: [absentNotionRow()] } };
      }
      if (request.path === MCP_SERVERS_PATH && request.method === "POST") {
        open = false;
        return { status: 201, body: { server: mcpServer() } };
      }
      return { status: 500, body: {} };
    }, trace);
    unbind = bindUnifiedConnectorConnectRuntime(() => runtimeFor(cloud, trace));

    await expect(
      connectUnifiedConnectorService(
        renderedInput(
          "notion",
          ABSENT_SNAPSHOT,
          () => true,
          () => open,
        ),
      ),
    ).rejects.toMatchObject({
      kind: "no_response",
      message: "Couldn't connect. Try again.",
    });
    expect(
      trace.filter(
        (line) => line.startsWith("GET") && line.includes(SERVICES_PATH),
      ),
    ).toEqual([`GET ${SERVICES_PATH}`]);
    expect(trace.filter((line) => line.startsWith("POST"))).toEqual([
      `POST ${MCP_SERVERS_PATH}`,
    ]);
  });

  it("reloads the captured query and does not resend when connect conflicts", async () => {
    const trace: string[] = [];
    const input = renderedInput(
      "notion",
      ABSENT_SNAPSHOT,
      () => true,
      () => true,
    );
    const invalidate = vi.spyOn(input.captured.client, "invalidateQueries");
    const cloud = cloudFor((request) => {
      const listed = listedOrNull(request, trace);
      if (listed !== null) return listed;
      if (request.path === SERVICES_PATH && request.method === "GET") {
        const created = trace.some(
          (line) => line === `POST ${MCP_SERVERS_PATH}`,
        );
        return {
          status: 200,
          body: {
            connectors: [
              created ? createdNotionRow(CREATED_SNAPSHOT) : absentNotionRow(),
            ],
          },
        };
      }
      if (request.path === MCP_SERVERS_PATH && request.method === "POST") {
        return { status: 201, body: { server: mcpServer() } };
      }
      if (request.path === CONNECT_PATH && request.method === "POST") {
        expect(request.body).toEqual({
          catalogueId: "notion",
          actionSnapshot: CREATED_SNAPSHOT,
        });
        return { status: 409, body: { code: "revision_conflict" } };
      }
      return { status: 500, body: {} };
    }, trace);
    unbind = bindUnifiedConnectorConnectRuntime(() => runtimeFor(cloud, trace));

    await expect(connectUnifiedConnectorService(input)).rejects.toMatchObject({
      kind: "no_response",
      message: "Couldn't connect. Try again.",
    });
    expect(
      trace.filter((line) => line === `POST ${CONNECT_PATH}`),
    ).toHaveLength(1);
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: input.captured.query.queryKey,
    });
  });

  it("reloads and does not write when the row has the same server but a newer stamp", async () => {
    const trace: string[] = [];
    const input = renderedInput(
      "notion",
      SNAPSHOT,
      () => true,
      () => true,
    );
    const invalidate = vi.spyOn(input.captured.client, "invalidateQueries");
    const cloud = cloudFor((request) => {
      if (request.path === SERVICES_PATH && request.method === "GET") {
        return {
          status: 200,
          body: { connectors: [createdNotionRow(NEWER_SNAPSHOT)] },
        };
      }
      return { status: 500, body: {} };
    }, trace);
    unbind = bindUnifiedConnectorConnectRuntime(() => runtimeFor(cloud, trace));

    await expect(connectUnifiedConnectorService(input)).rejects.toMatchObject({
      kind: "no_response",
      message: "Couldn't connect. Try again.",
    });
    expect(trace.filter((line) => line.startsWith("POST"))).toEqual([]);
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: input.captured.query.queryKey,
    });
  });

  it("reloads the spent absence when the read after a create cannot be used", async () => {
    const trace: string[] = [];
    const input = renderedInput(
      "notion",
      ABSENT_SNAPSHOT,
      () => true,
      () => true,
    );
    const invalidate = vi.spyOn(input.captured.client, "invalidateQueries");
    const cloud = cloudFor((request) => {
      const listed = listedOrNull(request, trace);
      if (listed !== null) return listed;
      if (request.path === SERVICES_PATH && request.method === "GET") {
        // The read taken after the create answers a body this build cannot
        // read: the create is committed, so the absence is spent either way.
        return trace.some((line) => line === `POST ${MCP_SERVERS_PATH}`)
          ? { status: 200, body: {} }
          : { status: 200, body: { connectors: [absentNotionRow()] } };
      }
      if (request.path === MCP_SERVERS_PATH && request.method === "POST") {
        return { status: 201, body: { server: mcpServer() } };
      }
      return { status: 500, body: {} };
    }, trace);
    unbind = bindUnifiedConnectorConnectRuntime(() => runtimeFor(cloud, trace));

    await expect(connectUnifiedConnectorService(input)).rejects.toMatchObject({
      kind: "unavailable",
    });
    expect(
      trace.filter((line) => line === `POST ${MCP_SERVERS_PATH}`),
    ).toHaveLength(1);
    expect(trace.filter((line) => line === `POST ${CONNECT_PATH}`)).toEqual([]);
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: input.captured.query.queryKey,
    });
  });

  it("reloads the spent absence when the Connect after a usable fresh read throws", async () => {
    const trace: string[] = [];
    const input = renderedInput(
      "notion",
      ABSENT_SNAPSHOT,
      () => true,
      () => true,
    );
    const invalidate = vi.spyOn(input.captured.client, "invalidateQueries");
    const cloud = cloudFor((request) => {
      const listed = listedOrNull(request, trace);
      if (listed !== null) return listed;
      if (request.path === SERVICES_PATH && request.method === "GET") {
        // The read after the create is usable and names the server it made,
        // so the fence this Connect carries is the fresh one.
        return trace.some((line) => line === `POST ${MCP_SERVERS_PATH}`)
          ? {
              status: 200,
              body: { connectors: [createdNotionRow(CREATED_SNAPSHOT)] },
            }
          : { status: 200, body: { connectors: [absentNotionRow()] } };
      }
      if (request.path === MCP_SERVERS_PATH && request.method === "POST") {
        return { status: 201, body: { server: mcpServer() } };
      }
      // The Connect answers a body this build cannot read, so it throws
      // instead of returning a reason: the send still left, and the absence
      // the press was fenced to is spent.
      if (request.path === CONNECT_PATH && request.method === "POST") {
        return { status: 200, body: {} };
      }
      return { status: 500, body: {} };
    }, trace);
    unbind = bindUnifiedConnectorConnectRuntime(() => runtimeFor(cloud, trace));

    await expect(connectUnifiedConnectorService(input)).rejects.toMatchObject({
      kind: "unavailable",
    });
    expect(
      trace.filter((line) => line === `POST ${MCP_SERVERS_PATH}`),
    ).toHaveLength(1);
    expect(
      trace.filter((line) => line === `POST ${CONNECT_PATH}`),
    ).toHaveLength(1);
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: input.captured.query.queryKey,
    });
  });

  it("reloads the captured read when the row pressed is not in the read it answers", async () => {
    const trace: string[] = [];
    const input = renderedInput(
      "notion",
      SNAPSHOT,
      () => true,
      () => true,
    );
    const invalidate = vi.spyOn(input.captured.client, "invalidateQueries");
    const cloud = cloudFor((request) => {
      if (request.path === SERVICES_PATH && request.method === "GET") {
        return { status: 200, body: { connectors: [] } };
      }
      return { status: 500, body: {} };
    }, trace);
    unbind = bindUnifiedConnectorConnectRuntime(() => runtimeFor(cloud, trace));

    await expect(connectUnifiedConnectorService(input)).rejects.toMatchObject({
      kind: "no_response",
      message: "Couldn't connect. Try again.",
    });
    expect(trace.filter((line) => line.startsWith("POST"))).toEqual([]);
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: input.captured.query.queryKey,
    });
  });

  it("watches for the return before the Slack start opens and does not refresh bot reads", async () => {
    const trace: string[] = [];
    const cloud = cloudFor((request) => {
      if (request.path === SERVICES_PATH && request.method === "GET") {
        return { status: 200, body: { connectors: [slackRow()] } };
      }
      if (request.path === SLACK_START_PATH && request.method === "POST") {
        return {
          status: 200,
          body: { url: "https://slack.com/oauth/v2/authorize?client_id=1" },
        };
      }
      return { status: 500, body: {} };
    }, trace);
    const spies = bindRecordingRuntime(cloud, trace);

    await connectUnifiedConnectorService(
      renderedInput(
        "slack",
        ABSENT_SNAPSHOT,
        () => true,
        () => true,
      ),
    );

    expect(spies.watchReturn).toHaveBeenCalledTimes(1);
    expect(registeredHandoff(spies.watchReturn)).toMatchObject({
      catalogueId: "slack",
      part: "events",
      serverId: null,
      owed: null,
    });
    expect(spies.invalidateBotConnectorSettings).not.toHaveBeenCalled();
    expect(
      trace.filter((line) => line === "watch" || line.startsWith("open")),
    ).toEqual([
      "watch",
      "open https://slack.com/oauth/v2/authorize?client_id=1",
    ]);
  });

  it("refreshes bot reads once and watches nothing when a tools connect has no authorization URL", async () => {
    const trace: string[] = [];
    const cloud = cloudFor((request) => {
      const listed = listedExistingOrNull(request);
      if (listed !== null) return listed;
      if (request.path === SERVICES_PATH && request.method === "GET") {
        return { status: 200, body: { connectors: [notionRow()] } };
      }
      if (request.path === CONNECT_PATH && request.method === "POST") {
        return {
          status: 200,
          body: { server: mcpServer(), authorizationUrl: null },
        };
      }
      return { status: 500, body: {} };
    }, trace);
    const spies = bindRecordingRuntime(cloud, trace);

    await connectUnifiedConnectorService(
      renderedInput(
        "notion",
        SNAPSHOT,
        () => true,
        () => true,
      ),
    );

    expect(spies.invalidateBotConnectorSettings).toHaveBeenCalledTimes(1);
    expect(spies.watchReturn).not.toHaveBeenCalled();
    expect(trace.some((line) => line.startsWith("open"))).toBe(false);
  });

  it("watches for the return and leaves bot reads alone when a tools connect hands off to the browser", async () => {
    const trace: string[] = [];
    const cloud = cloudFor((request) => {
      const listed = listedExistingOrNull(request);
      if (listed !== null) return listed;
      if (request.path === SERVICES_PATH && request.method === "GET") {
        return { status: 200, body: { connectors: [notionRow()] } };
      }
      if (request.path === CONNECT_PATH && request.method === "POST") {
        return {
          status: 200,
          body: {
            server: mcpServer(),
            authorizationUrl: "https://mcp.notion.com/authorize",
          },
        };
      }
      return { status: 500, body: {} };
    }, trace);
    const spies = bindRecordingRuntime(cloud, trace);

    await connectUnifiedConnectorService(
      renderedInput(
        "notion",
        SNAPSHOT,
        () => true,
        () => true,
      ),
    );

    expect(spies.watchReturn).toHaveBeenCalledTimes(1);
    expect(registeredHandoff(spies.watchReturn)).toMatchObject({
      catalogueId: "notion",
      part: "tools",
      serverId: SERVER_ID,
      owed: null,
    });
    expect(spies.invalidateBotConnectorSettings).not.toHaveBeenCalled();
    expect(
      trace.filter((line) => line === "watch" || line.startsWith("open")),
    ).toEqual(["watch", "open https://mcp.notion.com/authorize"]);
  });

  it("refuses a sentry row with only its events disconnected and sends nothing", async () => {
    const trace: string[] = [];
    const cloud = cloudFor((request) => {
      if (request.path === SERVICES_PATH && request.method === "GET") {
        return { status: 200, body: { connectors: [sentryRow()] } };
      }
      return { status: 500, body: {} };
    }, trace);
    const spies = bindRecordingRuntime(cloud, trace);

    await expect(
      connectUnifiedConnectorService(
        renderedInput(
          "sentry",
          ABSENT_SNAPSHOT,
          () => true,
          () => true,
        ),
      ),
    ).rejects.toMatchObject({
      kind: "no_response",
      message: "Couldn't connect. Try again.",
    });
    expect(trace).toEqual([`GET ${SERVICES_PATH}`]);
    expect(spies.watchReturn).not.toHaveBeenCalled();
  });

  it("refreshes the captured read before refusing when the Slack start conflicts", async () => {
    const trace: string[] = [];
    const input = renderedInput(
      "slack",
      ABSENT_SNAPSHOT,
      () => true,
      () => true,
    );
    const invalidate = vi.spyOn(input.captured.client, "invalidateQueries");
    const cloud = cloudFor((request) => {
      if (request.path === SERVICES_PATH && request.method === "GET") {
        return { status: 200, body: { connectors: [slackRow()] } };
      }
      if (request.path === SLACK_START_PATH && request.method === "POST") {
        return { status: 409, body: { code: "revision_conflict" } };
      }
      return { status: 500, body: {} };
    }, trace);
    unbind = bindUnifiedConnectorConnectRuntime(() => runtimeFor(cloud, trace));

    await expect(connectUnifiedConnectorService(input)).rejects.toMatchObject({
      kind: "invalid",
      message: "Couldn't connect. Try again.",
    });
    expect(trace.filter((line) => line.startsWith("POST"))).toEqual([
      `POST ${SLACK_START_PATH}`,
    ]);
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: input.captured.query.queryKey,
    });
  });

  it("leaves the captured answer unusable when the action re-read's body cannot be read", async () => {
    const trace: string[] = [];
    let usable = true;
    const cloud = cloudFor((request) => {
      if (request.path === SERVICES_PATH && request.method === "GET") {
        return usable
          ? { status: 200, body: { connectors: [{ catalogueId: "slack" }] } }
          : { status: 200, body: { connectors: [slackRow()] } };
      }
      return { status: 500, body: {} };
    }, trace);
    unbind = bindUnifiedConnectorConnectRuntime(() => runtimeFor(cloud, trace));
    const input = renderedInput(
      "slack",
      ABSENT_SNAPSHOT,
      () => usable,
      () => usable,
    );

    await expect(connectUnifiedConnectorService(input)).rejects.toMatchObject({
      kind: "unavailable",
    });
    // The press's own refresh leaves the rendered answer spent: a second
    // press on the same captured answer sends no write.
    usable = false;
    await expect(connectUnifiedConnectorService(input)).rejects.toMatchObject({
      kind: "no_response",
    });
    expect(trace.filter((line) => line.startsWith("POST"))).toEqual([]);
  });

  it("refuses a native GitHub row without a start, a create or a connect", async () => {
    const trace: string[] = [];
    const cloud = cloudFor((request) => {
      if (request.path === SERVICES_PATH && request.method === "GET") {
        return { status: 200, body: { connectors: [githubRow([], false)] } };
      }
      return { status: 500, body: {} };
    }, trace);
    unbind = bindUnifiedConnectorConnectRuntime(() => runtimeFor(cloud, trace));

    await expect(
      connectUnifiedConnectorService(
        renderedInput(
          "github",
          ABSENT_SNAPSHOT,
          () => true,
          () => true,
        ),
      ),
    ).rejects.toMatchObject({
      kind: "no_response",
      message: "Couldn't connect. Try again.",
    });
    expect(trace.filter((line) => line.startsWith("POST"))).toEqual([]);
    expect(trace.some((line) => line.startsWith("open"))).toBe(false);
  });

  it.each([
    { reason: "the server is missing from the list", servers: [] },
    {
      reason: "the listed server is a managed GitHub account",
      servers: [
        {
          ...(mcpServer() as Record<string, unknown>),
          managedGithub: {
            linkId: "11111111-0000-4000-8000-000000000001",
            ownershipGeneration: "22222222-0000-4000-8000-000000000001",
            revision: 1,
            nativeKey: "github_1",
            accountLogin: "octo-1",
          },
        },
      ],
    },
  ])("sends no connect when $reason", async ({ servers }) => {
    const trace: string[] = [];
    const cloud = cloudFor((request) => {
      const listed = listedServers(request, servers);
      if (listed !== null) return listed;
      if (request.path === SERVICES_PATH && request.method === "GET") {
        return { status: 200, body: { connectors: [notionRow()] } };
      }
      return { status: 500, body: {} };
    }, trace);
    unbind = bindUnifiedConnectorConnectRuntime(() => runtimeFor(cloud, trace));

    await expect(
      connectUnifiedConnectorService(
        renderedInput(
          "notion",
          SNAPSHOT,
          () => true,
          () => true,
        ),
      ),
    ).rejects.toBeInstanceOf(Error);
    expect(trace.filter((line) => line.startsWith("POST"))).toEqual([]);
    expect(trace.some((line) => line.startsWith("open"))).toBe(false);
  });
  it("does not automatically retry Jira after tools connect when the fresh row is awaiting approval", async () => {
    const trace: string[] = [];
    let serviceReads = 0;
    const awaitingSnapshot: ConnectorServiceActionSnapshot = {
      tools: {
        serverId: SERVER_ID,
        updatedAt: "2026-12-12T00:03:00.000Z",
      },
      install: {
        installKey: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
        ownershipGeneration: "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff",
        credentialRevision: 14,
      },
    };
    const awaitingRow = {
      catalogueId: "atlassian",
      tools: { status: "connected", serverId: SERVER_ID },
      events: {
        status: "awaiting_approval",
        installs: [
          {
            id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
            environmentId: ENVIRONMENT_ID,
            provider: "jira",
            vendorAccountId: null,
            vendorAccountLabel: null,
            botAddress: null,
            status: "awaiting_approval",
            statusReason: "approval pending",
          },
        ],
      },
      actionSnapshot: awaitingSnapshot,
    };
    const initialRow = {
      catalogueId: "atlassian",
      tools: { status: "disconnected", serverId: SERVER_ID },
      events: { status: "disconnected", installs: [] },
      actionSnapshot: SNAPSHOT,
    };
    const jiraStartPath =
      "/api/v3/environments/" +
      ENVIRONMENT_ID +
      "/connector-installs/jira/start";
    const cloud = cloudFor((request) => {
      const listed = listedExistingOrNull(request);
      if (listed !== null) return listed;
      if (request.path === SERVICES_PATH && request.method === "GET") {
        serviceReads += 1;
        return {
          status: 200,
          body: {
            connectors: [serviceReads === 1 ? initialRow : awaitingRow],
          },
        };
      }
      if (request.path === CONNECT_PATH && request.method === "POST") {
        expect(request.body).toEqual({
          catalogueId: "atlassian",
          actionSnapshot: SNAPSHOT,
        });
        return {
          status: 200,
          body: { server: mcpServer(), authorizationUrl: null },
        };
      }
      if (request.path === jiraStartPath && request.method === "POST") {
        expect(request.body).toEqual({ actionSnapshot: awaitingSnapshot });
        return {
          status: 200,
          body: {
            url: "https://auth.atlassian.com/oauth/authorize?state=manual",
          },
        };
      }
      return { status: 500, body: {} };
    }, trace);
    const spies = bindRecordingRuntime(cloud, trace);

    await expect(
      connectUnifiedConnectorService(
        renderedInput(
          "atlassian",
          SNAPSHOT,
          () => true,
          () => true,
        ),
      ),
    ).rejects.toThrow("Couldn't connect. Try again.");

    expect(trace.filter((line) => line.startsWith("POST"))).toEqual([
      "POST " + CONNECT_PATH,
    ]);
    expect(spies.watchReturn).not.toHaveBeenCalled();
    expect(trace.some((line) => line.startsWith("open "))).toBe(false);

    // The row is still awaiting approval. A new user press may retry it using
    // that row's current rendered snapshot.
    await connectUnifiedConnectorService(
      renderedInput(
        "atlassian",
        awaitingSnapshot,
        () => true,
        () => true,
      ),
    );

    expect(
      trace.filter((line) => line === "POST " + jiraStartPath),
    ).toHaveLength(1);
    expect(trace.filter((line) => line.startsWith("POST"))).toEqual([
      "POST " + CONNECT_PATH,
      "POST " + jiraStartPath,
    ]);
    expect(trace).toContain(
      "open https://auth.atlassian.com/oauth/authorize?state=manual",
    );
  });

  it("chooses tools before a pending Jira retry when tools are disconnected", async () => {
    const trace: string[] = [];
    const pendingSnapshot: ConnectorServiceActionSnapshot = {
      tools: {
        serverId: SERVER_ID,
        updatedAt: "2026-12-12T00:04:00.000Z",
      },
      install: {
        installKey: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
        ownershipGeneration: "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff",
        credentialRevision: 14,
      },
    };
    const pendingRow = {
      catalogueId: "atlassian",
      tools: { status: "disconnected", serverId: SERVER_ID },
      events: {
        status: "awaiting_approval",
        installs: [
          {
            id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
            environmentId: ENVIRONMENT_ID,
            provider: "jira",
            vendorAccountId: null,
            vendorAccountLabel: null,
            botAddress: null,
            status: "awaiting_approval",
            statusReason: "approval pending",
          },
        ],
      },
      actionSnapshot: pendingSnapshot,
    };
    const jiraStartPath =
      "/api/v3/environments/" +
      ENVIRONMENT_ID +
      "/connector-installs/jira/start";
    const cloud = cloudFor((request) => {
      const listed = listedExistingOrNull(request);
      if (listed !== null) return listed;
      if (request.path === SERVICES_PATH && request.method === "GET") {
        return { status: 200, body: { connectors: [pendingRow] } };
      }
      if (request.path === CONNECT_PATH && request.method === "POST") {
        expect(request.body).toEqual({
          catalogueId: "atlassian",
          actionSnapshot: pendingSnapshot,
        });
        return {
          status: 200,
          body: { server: mcpServer(), authorizationUrl: null },
        };
      }
      if (request.path === jiraStartPath && request.method === "POST") {
        return {
          status: 200,
          body: {
            url: "https://auth.atlassian.com/oauth/authorize?state=wrong",
          },
        };
      }
      return { status: 500, body: {} };
    }, trace);
    unbind = bindUnifiedConnectorConnectRuntime(() => runtimeFor(cloud, trace));

    await connectUnifiedConnectorService(
      renderedInput(
        "atlassian",
        pendingSnapshot,
        () => true,
        () => true,
      ),
    );

    expect(trace.filter((line) => line.startsWith("POST"))).toEqual([
      "POST " + CONNECT_PATH,
    ]);
    expect(trace.some((line) => line.startsWith("open "))).toBe(false);
  });

  it("does not refuse the write's own refresh when current ends but lifetime holds", async () => {
    const trace: string[] = [];
    let current = true;
    const cloud = cloudFor((request) => {
      const listed = listedExistingOrNull(request);
      if (listed !== null) return listed;
      if (request.path === SERVICES_PATH && request.method === "GET") {
        return { status: 200, body: { connectors: [notionRow()] } };
      }
      if (request.path === CONNECT_PATH && request.method === "POST") {
        // The write's own refresh retires the rendered answer this attempt
        // read, which must not turn the rest of this attempt into a refusal.
        current = false;
        return {
          status: 200,
          body: {
            server: mcpServer(),
            authorizationUrl: "https://mcp.notion.com/authorize",
          },
        };
      }
      return { status: 500, body: {} };
    }, trace);
    unbind = bindUnifiedConnectorConnectRuntime(() => runtimeFor(cloud, trace));

    await connectUnifiedConnectorService(
      renderedInput(
        "notion",
        SNAPSHOT,
        () => current,
        () => true,
      ),
    );

    expect(trace).toContain("open https://mcp.notion.com/authorize");
  });
});
