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

const ENVIRONMENT_ID = "env-connectors";
const VIEWER_ID = "user-1";
const SERVER_ID = "11111111-1111-4111-8111-111111111111";
const SERVICES_PATH = `/api/v3/environments/${ENVIRONMENT_ID}/connector-services`;
const SLACK_START_PATH = `/api/v3/environments/${ENVIRONMENT_ID}/connector-installs/slack/start`;
const SENTRY_START_PATH = `/api/v3/environments/${ENVIRONMENT_ID}/connector-installs/sentry/start`;
const SENTRY_CONSENT_URL = "https://sentry.io/oauth/authorize?installationId=abc";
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

function githubRow(): unknown {
  return {
    catalogueId: "github",
    tools: { status: "disconnected", serverId: SERVER_ID },
    events: null,
    actionSnapshot: SNAPSHOT,
  };
}

function mcpServer(): unknown {
  return {
    id: SERVER_ID,
    name: "GitHub",
    transport: "http",
    url: "https://api.githubcopilot.com/mcp/",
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
    signInUrl: "https://authn.example.test",
    teamHandle: () => "acme",
    stillCurrent: () => true,
    invalidate: () => undefined,
    invalidateBotConnectorSettings: () => undefined,
    watchReturn: () => undefined,
  };
}

function renderedInput(
  catalogueId: string,
  actionSnapshot: ConnectorServiceActionSnapshot,
  current: () => boolean,
): UnifiedConnectorConnectInput {
  const client = new QueryClient();
  const query = client.getQueryCache().build(client, {
    queryKey: ["environment", "connector-services", ENVIRONMENT_ID, VIEWER_ID],
    queryFn: () => Promise.resolve(null),
  });
  return {
    environmentId: ENVIRONMENT_ID,
    catalogueId,
    current,
    actionSnapshot,
    captured: {
      client,
      auth: {
        currentAuthEra: () => ({ identity: null, credentialGeneration: 0 }),
      },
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

/** Sentry with its own events not connected and its tools in the given state. */
function sentryRow(toolsStatus: "connected" | "disconnected"): unknown {
  return {
    catalogueId: "sentry",
    tools: { status: toolsStatus, serverId: SERVER_ID },
    events: { status: "disconnected", installs: [] },
    actionSnapshot: SNAPSHOT,
  };
}

function absentGithubRow(): unknown {
  return {
    catalogueId: "github",
    tools: { status: "disconnected", serverId: null },
    events: null,
    actionSnapshot: ABSENT_SNAPSHOT,
  };
}

function createdGithubRow(snapshot: ConnectorServiceActionSnapshot): unknown {
  return {
    catalogueId: "github",
    tools: {
      status: "disconnected",
      serverId: snapshot.tools?.serverId ?? null,
    },
    events: null,
    actionSnapshot: snapshot,
  };
}

function listedOrNull(request: RecordedRequest): {
  readonly status: number;
  readonly body: unknown;
} | null {
  if (request.method !== "GET") return null;
  if (request.path === MCP_SERVERS_PATH) {
    return { status: 200, body: { servers: [] } };
  }
  if (request.path === ITEMS_PATH) return { status: 200, body: { items: [] } };
  if (request.path === SECRETS_PATH) {
    return { status: 200, body: { secrets: [], removed: [] } };
  }
  return null;
}

interface BotRefreshSpies {
  readonly invalidate: Mock<UnifiedConnectorConnectRuntime["invalidate"]>;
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
  const invalidate = vi.fn<UnifiedConnectorConnectRuntime["invalidate"]>();
  unbind = bindUnifiedConnectorConnectRuntime(() => ({
    ...runtimeFor(cloud, trace),
    invalidate,
    watchReturn,
    invalidateBotConnectorSettings,
  }));
  return { invalidate, watchReturn, invalidateBotConnectorSettings };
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
      renderedInput("slack", ABSENT_SNAPSHOT, () => {
        trace.push("current");
        return true;
      }),
    );

    expect(trace).toEqual([
      "current",
      "current",
      `GET ${SERVICES_PATH}`,
      "current",
      `POST ${SLACK_START_PATH}`,
      "current",
      "current",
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
        renderedInput("slack", ABSENT_SNAPSHOT, () => {
          checks += 1;
          return checks < 4;
        }),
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
        renderedInput("slack", ABSENT_SNAPSHOT, () => {
          checks += 1;
          return checks < 3;
        }),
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
      teamHandle: (environmentId) => {
        reads.push("team");
        return runtime.teamHandle(environmentId);
      },
      get signInUrl() {
        reads.push("signIn");
        return "https://authn.example.test";
      },
      stillCurrent: () => {
        reads.push("still");
        return false;
      },
    }));

    await connectUnifiedConnectorService(
      renderedInput("slack", ABSENT_SNAPSHOT, () => true),
    );

    expect(reads).toEqual(["cloud", "signIn", "team"]);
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
        renderedInput("slack", ABSENT_SNAPSHOT, () => false),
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
        renderedInput("slack", ABSENT_SNAPSHOT, () => true),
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
        renderedInput("slack", ABSENT_SNAPSHOT, () => open),
      ),
    ).rejects.toMatchObject({ kind: "no_response" });
    expect(trace).toEqual([`GET ${SERVICES_PATH}`, `POST ${SLACK_START_PATH}`]);
  });

  it("checks the rendered answer before a tools connect and its browser handoff", async () => {
    const trace: string[] = [];
    const cloud = cloudFor((request) => {
      if (request.path === SERVICES_PATH && request.method === "GET") {
        return { status: 200, body: { connectors: [githubRow()] } };
      }
      if (request.path === CONNECT_PATH && request.method === "POST") {
        expect(request.body).toEqual({
          catalogueId: "github",
          actionSnapshot: SNAPSHOT,
        });
        return {
          status: 200,
          body: {
            server: mcpServer(),
            authorizationUrl: "https://github.com/login/oauth/authorize",
          },
        };
      }
      return { status: 500, body: {} };
    }, trace);
    unbind = bindUnifiedConnectorConnectRuntime(() => runtimeFor(cloud, trace));

    await connectUnifiedConnectorService(
      renderedInput("github", SNAPSHOT, () => {
        trace.push("current");
        return true;
      }),
    );

    expect(trace).toEqual([
      "current",
      "current",
      `GET ${SERVICES_PATH}`,
      "current",
      `POST ${CONNECT_PATH}`,
      "current",
      "current",
      "open https://github.com/login/oauth/authorize",
    ]);
  });

  it("creates with the rendered absence snapshot and connects with the fresh row", async () => {
    const trace: string[] = [];
    const cloud = cloudFor((request) => {
      const listed = listedOrNull(request);
      if (listed !== null) return listed;
      if (request.path === SERVICES_PATH && request.method === "GET") {
        const created = trace.some(
          (line) => line === `POST ${MCP_SERVERS_PATH}`,
        );
        return {
          status: 200,
          body: {
            connectors: [
              created ? createdGithubRow(CREATED_SNAPSHOT) : absentGithubRow(),
            ],
          },
        };
      }
      if (request.path === MCP_SERVERS_PATH && request.method === "POST") {
        expect(request.body).toMatchObject({
          catalogueId: "github",
          actionSnapshot: ABSENT_SNAPSHOT,
        });
        return { status: 201, body: { server: mcpServer() } };
      }
      if (request.path === CONNECT_PATH && request.method === "POST") {
        expect(request.body).toEqual({
          catalogueId: "github",
          actionSnapshot: CREATED_SNAPSHOT,
        });
        return {
          status: 200,
          body: {
            server: mcpServer(),
            authorizationUrl: "https://github.com/login/oauth/authorize",
          },
        };
      }
      return { status: 500, body: {} };
    }, trace);
    unbind = bindUnifiedConnectorConnectRuntime(() => runtimeFor(cloud, trace));

    await connectUnifiedConnectorService(
      renderedInput("github", ABSENT_SNAPSHOT, () => true),
    );

    expect(trace.filter((line) => line.startsWith("POST"))).toEqual([
      `POST ${MCP_SERVERS_PATH}`,
      `POST ${CONNECT_PATH}`,
    ]);
  });

  it("reloads the captured query and does not connect when create conflicts", async () => {
    const trace: string[] = [];
    const input = renderedInput("github", ABSENT_SNAPSHOT, () => true);
    const invalidate = vi.spyOn(input.captured.client, "invalidateQueries");
    const cloud = cloudFor((request) => {
      const listed = listedOrNull(request);
      if (listed !== null) return listed;
      if (request.path === SERVICES_PATH) {
        return { status: 200, body: { connectors: [absentGithubRow()] } };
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
    const input = renderedInput("github", ABSENT_SNAPSHOT, () => true);
    const invalidate = vi.spyOn(input.captured.client, "invalidateQueries");
    const cloud = cloudFor((request) => {
      if (request.path === SERVICES_PATH && request.method === "GET") {
        return {
          status: 200,
          body: { connectors: [createdGithubRow(CREATED_SNAPSHOT)] },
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
      const listed = listedOrNull(request);
      if (listed !== null) return listed;
      if (request.path === SERVICES_PATH && request.method === "GET") {
        const created = trace.some(
          (line) => line === `POST ${MCP_SERVERS_PATH}`,
        );
        return {
          status: 200,
          body: {
            connectors: [created ? createdGithubRow(other) : absentGithubRow()],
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
        renderedInput("github", ABSENT_SNAPSHOT, () => true),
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
      const listed = listedOrNull(request);
      if (listed !== null) return listed;
      if (request.path === SERVICES_PATH) {
        return { status: 200, body: { connectors: [absentGithubRow()] } };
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
        renderedInput("github", ABSENT_SNAPSHOT, () => open),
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
    const input = renderedInput("github", ABSENT_SNAPSHOT, () => true);
    const invalidate = vi.spyOn(input.captured.client, "invalidateQueries");
    const cloud = cloudFor((request) => {
      const listed = listedOrNull(request);
      if (listed !== null) return listed;
      if (request.path === SERVICES_PATH && request.method === "GET") {
        const created = trace.some(
          (line) => line === `POST ${MCP_SERVERS_PATH}`,
        );
        return {
          status: 200,
          body: {
            connectors: [
              created ? createdGithubRow(CREATED_SNAPSHOT) : absentGithubRow(),
            ],
          },
        };
      }
      if (request.path === MCP_SERVERS_PATH && request.method === "POST") {
        return { status: 201, body: { server: mcpServer() } };
      }
      if (request.path === CONNECT_PATH && request.method === "POST") {
        expect(request.body).toEqual({
          catalogueId: "github",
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
    const input = renderedInput("github", SNAPSHOT, () => true);
    const invalidate = vi.spyOn(input.captured.client, "invalidateQueries");
    const cloud = cloudFor((request) => {
      if (request.path === SERVICES_PATH && request.method === "GET") {
        return {
          status: 200,
          body: { connectors: [createdGithubRow(NEWER_SNAPSHOT)] },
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
      renderedInput("slack", ABSENT_SNAPSHOT, () => true),
    );

    expect(spies.watchReturn).toHaveBeenCalledTimes(1);
    expect(spies.watchReturn).toHaveBeenCalledWith(
      ENVIRONMENT_ID,
      "slack",
      expect.any(Function),
    );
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
      if (request.path === SERVICES_PATH && request.method === "GET") {
        return { status: 200, body: { connectors: [githubRow()] } };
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
      renderedInput("github", SNAPSHOT, () => true),
    );

    expect(spies.invalidateBotConnectorSettings).toHaveBeenCalledTimes(1);
    expect(spies.watchReturn).not.toHaveBeenCalled();
    expect(trace.some((line) => line.startsWith("open"))).toBe(false);
  });

  it("watches for the return and leaves bot reads alone when a tools connect hands off to the browser", async () => {
    const trace: string[] = [];
    const cloud = cloudFor((request) => {
      if (request.path === SERVICES_PATH && request.method === "GET") {
        return { status: 200, body: { connectors: [githubRow()] } };
      }
      if (request.path === CONNECT_PATH && request.method === "POST") {
        return {
          status: 200,
          body: {
            server: mcpServer(),
            authorizationUrl: "https://github.com/login/oauth/authorize",
          },
        };
      }
      return { status: 500, body: {} };
    }, trace);
    const spies = bindRecordingRuntime(cloud, trace);

    await connectUnifiedConnectorService(
      renderedInput("github", SNAPSHOT, () => true),
    );

    expect(spies.watchReturn).toHaveBeenCalledTimes(1);
    expect(spies.watchReturn).toHaveBeenCalledWith(
      ENVIRONMENT_ID,
      "github",
      expect.any(Function),
    );
    expect(spies.invalidateBotConnectorSettings).not.toHaveBeenCalled();
    expect(
      trace.filter((line) => line === "watch" || line.startsWith("open")),
    ).toEqual(["watch", "open https://github.com/login/oauth/authorize"]);
  });

  it("starts Sentry with the rendered snapshot, watches for the return, then opens the consent page", async () => {
    const trace: string[] = [];
    const cloud = cloudFor((request) => {
      if (request.path === SERVICES_PATH && request.method === "GET") {
        return {
          status: 200,
          body: { connectors: [sentryRow("connected")] },
        };
      }
      if (request.path === SENTRY_START_PATH && request.method === "POST") {
        expect(request.body).toEqual({ actionSnapshot: SNAPSHOT });
        return {
          status: 200,
          body: { kind: "authorization_required", url: SENTRY_CONSENT_URL },
        };
      }
      return { status: 500, body: {} };
    }, trace);
    const spies = bindRecordingRuntime(cloud, trace);

    await connectUnifiedConnectorService(
      renderedInput("sentry", SNAPSHOT, () => true),
    );

    expect(spies.watchReturn).toHaveBeenCalledTimes(1);
    expect(spies.watchReturn).toHaveBeenCalledWith(
      ENVIRONMENT_ID,
      "sentry",
      expect.any(Function),
    );
    expect(spies.invalidateBotConnectorSettings).not.toHaveBeenCalled();
    expect(
      trace.filter((line) => line === "watch" || line.startsWith("open")),
    ).toEqual(["watch", `open ${SENTRY_CONSENT_URL}`]);
    expect(trace.filter((line) => line.startsWith("POST"))).toEqual([
      `POST ${SENTRY_START_PATH}`,
    ]);
  });

  it("opens nothing and refreshes the combined and bot reads once when Sentry start answers connected", async () => {
    const trace: string[] = [];
    const cloud = cloudFor((request) => {
      if (request.path === SERVICES_PATH && request.method === "GET") {
        return {
          status: 200,
          body: { connectors: [sentryRow("connected")] },
        };
      }
      if (request.path === SENTRY_START_PATH && request.method === "POST") {
        return { status: 200, body: { kind: "connected" } };
      }
      return { status: 500, body: {} };
    }, trace);
    const spies = bindRecordingRuntime(cloud, trace);

    await connectUnifiedConnectorService(
      renderedInput("sentry", SNAPSHOT, () => true),
    );

    expect(spies.invalidate).toHaveBeenCalledTimes(1);
    expect(spies.invalidate).toHaveBeenCalledWith(ENVIRONMENT_ID);
    expect(spies.invalidateBotConnectorSettings).toHaveBeenCalledTimes(1);
    expect(spies.watchReturn).not.toHaveBeenCalled();
    expect(trace.some((line) => line.startsWith("open"))).toBe(false);
  });

  it("rejects, opens nothing and watches nothing when the Sentry start fails", async () => {
    const trace: string[] = [];
    const cloud = cloudFor((request) => {
      if (request.path === SERVICES_PATH && request.method === "GET") {
        return {
          status: 200,
          body: { connectors: [sentryRow("connected")] },
        };
      }
      return { status: 500, body: {} };
    }, trace);
    const spies = bindRecordingRuntime(cloud, trace);

    await expect(
      connectUnifiedConnectorService(
        renderedInput("sentry", SNAPSHOT, () => true),
      ),
    ).rejects.toBeInstanceOf(Error);

    expect(spies.watchReturn).not.toHaveBeenCalled();
    expect(spies.invalidateBotConnectorSettings).not.toHaveBeenCalled();
    expect(trace.some((line) => line.startsWith("open"))).toBe(false);
  });

  it("connects only the tools of a Sentry row with tools disconnected and does not chain a Sentry start", async () => {
    const trace: string[] = [];
    const cloud = cloudFor((request) => {
      if (request.path === SERVICES_PATH && request.method === "GET") {
        return {
          status: 200,
          body: { connectors: [sentryRow("disconnected")] },
        };
      }
      if (request.path === CONNECT_PATH && request.method === "POST") {
        expect(request.body).toEqual({
          catalogueId: "sentry",
          actionSnapshot: SNAPSHOT,
        });
        return {
          status: 200,
          body: { server: mcpServer(), authorizationUrl: null },
        };
      }
      return { status: 500, body: {} };
    }, trace);
    const spies = bindRecordingRuntime(cloud, trace);

    await connectUnifiedConnectorService(
      renderedInput("sentry", SNAPSHOT, () => true),
    );

    expect(trace.filter((line) => line.startsWith("POST"))).toEqual([
      `POST ${CONNECT_PATH}`,
    ]);
    expect(spies.invalidateBotConnectorSettings).toHaveBeenCalledTimes(1);
    expect(spies.watchReturn).not.toHaveBeenCalled();
    expect(trace.some((line) => line.startsWith("open"))).toBe(false);
  });
});
