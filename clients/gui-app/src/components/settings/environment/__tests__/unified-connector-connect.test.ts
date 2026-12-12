import "../../../../../__tests__/test-browser-apis";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it } from "vitest";
import type {
  EnvironmentCloud,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import {
  bindUnifiedConnectorConnectRuntime,
  connectUnifiedConnectorService,
  type UnifiedConnectorConnectRuntime,
} from "../unified-connector-connect";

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
  };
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
    unbind = bindUnifiedConnectorConnectRuntime(() =>
      runtimeFor(cloud, trace),
    );

    await connectUnifiedConnectorService({
      environmentId: ENVIRONMENT_ID,
      catalogueId: "slack",
      current: () => {
        trace.push("current");
        return true;
      },
    });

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
    unbind = bindUnifiedConnectorConnectRuntime(() =>
      runtimeFor(cloud, trace),
    );

    await expect(
      connectUnifiedConnectorService({
        environmentId: ENVIRONMENT_ID,
        catalogueId: "slack",
        current: () => {
          checks += 1;
          return checks < 4;
        },
      }),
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
    unbind = bindUnifiedConnectorConnectRuntime(() =>
      runtimeFor(cloud, trace),
    );

    await expect(
      connectUnifiedConnectorService({
        environmentId: ENVIRONMENT_ID,
        catalogueId: "slack",
        current: () => {
          checks += 1;
          return checks < 3;
        },
      }),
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

    await connectUnifiedConnectorService({
      environmentId: ENVIRONMENT_ID,
      catalogueId: "slack",
      current: () => true,
    });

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
    unbind = bindUnifiedConnectorConnectRuntime(() =>
      runtimeFor(cloud, trace),
    );
    await expect(
      connectUnifiedConnectorService({
        environmentId: ENVIRONMENT_ID,
        catalogueId: "slack",
        current: () => false,
      }),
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
    unbind = bindUnifiedConnectorConnectRuntime(() =>
      runtimeFor(cloud, trace),
    );

    await expect(
      connectUnifiedConnectorService({
        environmentId: ENVIRONMENT_ID,
        catalogueId: "slack",
        current: () => true,
      }),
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
      connectUnifiedConnectorService({
        environmentId: ENVIRONMENT_ID,
        catalogueId: "slack",
        current: () => open,
      }),
    ).rejects.toMatchObject({ kind: "no_response" });
    expect(trace).toEqual([
      `GET ${SERVICES_PATH}`,
      `POST ${SLACK_START_PATH}`,
    ]);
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
    unbind = bindUnifiedConnectorConnectRuntime(() =>
      runtimeFor(cloud, trace),
    );

    await connectUnifiedConnectorService({
      environmentId: ENVIRONMENT_ID,
      catalogueId: "github",
      current: () => {
        trace.push("current");
        return true;
      },
    });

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
});
