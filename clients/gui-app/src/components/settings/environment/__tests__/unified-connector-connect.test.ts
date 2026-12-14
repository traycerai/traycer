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

function githubRow(): unknown {
  return {
    catalogueId: "github",
    tools: { status: "disconnected", serverId: SERVER_ID },
    events: null,
    actionSnapshot: SNAPSHOT,
  };
}

/** A GitHub row whose events are managed elsewhere: tools connect still owes the team page. */
function managedGithubRow(): unknown {
  return {
    catalogueId: "github",
    tools: { status: "disconnected", serverId: SERVER_ID },
    events: { kind: "managed_elsewhere", status: "disconnected", installs: [] },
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
      renderedInput(
        "slack",
        ABSENT_SNAPSHOT,
        () => true,
        () => true,
      ),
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
      renderedInput(
        "github",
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

    expect(trace).toEqual([
      "current",
      "lifetime",
      "current",
      `GET ${SERVICES_PATH}`,
      "current",
      `POST ${CONNECT_PATH}`,
      "lifetime",
      "lifetime",
      "lifetime",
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
      renderedInput(
        "github",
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
      "github",
      ABSENT_SNAPSHOT,
      () => true,
      () => true,
    );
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
    const input = renderedInput(
      "github",
      ABSENT_SNAPSHOT,
      () => true,
      () => true,
    );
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
        renderedInput(
          "github",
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
      "github",
      ABSENT_SNAPSHOT,
      () => true,
      () => true,
    );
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
    const input = renderedInput(
      "github",
      SNAPSHOT,
      () => true,
      () => true,
    );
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

  it("reloads the spent absence when the read after a create cannot be used", async () => {
    const trace: string[] = [];
    const input = renderedInput(
      "github",
      ABSENT_SNAPSHOT,
      () => true,
      () => true,
    );
    const invalidate = vi.spyOn(input.captured.client, "invalidateQueries");
    const cloud = cloudFor((request) => {
      const listed = listedOrNull(request);
      if (listed !== null) return listed;
      if (request.path === SERVICES_PATH && request.method === "GET") {
        // The read taken after the create answers a body this build cannot
        // read: the create is committed, so the absence is spent either way.
        return trace.some((line) => line === `POST ${MCP_SERVERS_PATH}`)
          ? { status: 200, body: {} }
          : { status: 200, body: { connectors: [absentGithubRow()] } };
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
      "github",
      ABSENT_SNAPSHOT,
      () => true,
      () => true,
    );
    const invalidate = vi.spyOn(input.captured.client, "invalidateQueries");
    const cloud = cloudFor((request) => {
      const listed = listedOrNull(request);
      if (listed !== null) return listed;
      if (request.path === SERVICES_PATH && request.method === "GET") {
        // The read after the create is usable and names the server it made,
        // so the fence this Connect carries is the fresh one.
        return trace.some((line) => line === `POST ${MCP_SERVERS_PATH}`)
          ? {
              status: 200,
              body: { connectors: [createdGithubRow(CREATED_SNAPSHOT)] },
            }
          : { status: 200, body: { connectors: [absentGithubRow()] } };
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
      "github",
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
      renderedInput(
        "github",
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
      renderedInput(
        "github",
        SNAPSHOT,
        () => true,
        () => true,
      ),
    );

    expect(spies.watchReturn).toHaveBeenCalledTimes(1);
    expect(registeredHandoff(spies.watchReturn)).toMatchObject({
      catalogueId: "github",
      part: "tools",
      serverId: SERVER_ID,
      owed: null,
    });
    expect(spies.invalidateBotConnectorSettings).not.toHaveBeenCalled();
    expect(
      trace.filter((line) => line === "watch" || line.startsWith("open")),
    ).toEqual(["watch", "open https://github.com/login/oauth/authorize"]);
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

  it("registers the owed github-team watch and opens nothing when lifetime ends before the link", async () => {
    const trace: string[] = [];
    let lifetime = true;
    const cloud = cloudFor((request) => {
      if (request.path === SERVICES_PATH && request.method === "GET") {
        return { status: 200, body: { connectors: [managedGithubRow()] } };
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
    const watchReturn = vi.fn<UnifiedConnectorConnectRuntime["watchReturn"]>(
      () => {
        // The lifetime ends in the window between the watch registering and
        // the page opening.
        lifetime = false;
      },
    );
    unbind = bindUnifiedConnectorConnectRuntime(() => ({
      ...runtimeFor(cloud, trace),
      watchReturn,
    }));

    await expect(
      connectUnifiedConnectorService(
        renderedInput(
          "github",
          SNAPSHOT,
          () => true,
          () => lifetime,
        ),
      ),
    ).rejects.toMatchObject({ kind: "no_response" });

    // The hand-off names the part that write connected and the step the
    // service still owes, so the watch can read a fresh row for both.
    expect(registeredHandoff(watchReturn)).toMatchObject({
      catalogueId: "github",
      part: "tools",
      serverId: SERVER_ID,
      owed: { kind: "github-team" },
    });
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
      const listed = listedOrNull(request);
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
      const listed = listedOrNull(request);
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
      if (request.path === SERVICES_PATH && request.method === "GET") {
        return { status: 200, body: { connectors: [githubRow()] } };
      }
      if (request.path === CONNECT_PATH && request.method === "POST") {
        // The write's own refresh retires the rendered answer this attempt
        // read, which must not turn the rest of this attempt into a refusal.
        current = false;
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
      renderedInput(
        "github",
        SNAPSHOT,
        () => current,
        () => true,
      ),
    );

    expect(trace).toContain("open https://github.com/login/oauth/authorize");
  });
});
