import { describe, expect, it } from "vitest";
import {
  listConfigurationConnectors,
  listConfigurationConnectorInstalls,
  listConfigurationConnectorProviders,
} from "../configuration-connectors";
import {
  EnvironmentCloudError,
  type EnvironmentCloud,
  type EnvironmentTransportRequest,
} from "../environment-cloud";
import { createEnvironmentCloud } from "./environment-cloud-test-support";

const ENVIRONMENT_ID = "team-a";
const MCP_SERVER_ID = "550e8400-e29b-41d4-a716-446655440000";
const OTHER_SERVER_ID = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
const OWNERSHIP_GENERATION = "9b2f5c1e-3a4d-4e6f-8a7b-1c2d3e4f5a6b";
const toolsSnapshot = {
  serverId: MCP_SERVER_ID,
  updatedAt: "2026-12-12T08:30:00.000Z",
} as const;
const noActionSnapshot = { tools: null, install: null } as const;
const githubActionSnapshot = { tools: toolsSnapshot, install: null } as const;
const install = {
  id: "github:installation:opaque-7f4c",
  environmentId: ENVIRONMENT_ID,
  provider: "github",
  vendorAccountId: null,
  vendorAccountLabel: null,
  botAddress: null,
  status: "connected",
  statusReason: null,
} as const;
const slackInstall = {
  ...install,
  id: MCP_SERVER_ID,
  provider: "slack",
  botAddress: null,
} as const;
const slackActionSnapshot = {
  tools: toolsSnapshot,
  install: {
    installKey: MCP_SERVER_ID,
    ownershipGeneration: OWNERSHIP_GENERATION,
    credentialRevision: 3,
  },
} as const;

function cloudReturning(body: unknown): {
  readonly cloud: EnvironmentCloud;
  readonly requests: EnvironmentTransportRequest[];
} {
  const requests: EnvironmentTransportRequest[] = [];
  const cloud = createEnvironmentCloud("fixture bearer");
  return {
    cloud: {
      ...cloud,
      transport: async (request) => {
        requests.push(request);
        return { status: 200, text: JSON.stringify(body) };
      },
    },
    requests,
  };
}

describe("listConfigurationConnectorInstalls", () => {
  it("requests the scoped install list and preserves opaque ids and status", async () => {
    const install = {
      id: "github:installation:opaque-7f4c",
      environmentId: ENVIRONMENT_ID,
      provider: "github",
      vendorAccountId: null,
      vendorAccountLabel: null,
      botAddress: null,
      status: "awaiting_approval",
      statusReason: "approval pending",
    } as const;
    const { cloud, requests } = cloudReturning({
      futurePage: true,
      installs: [{ ...install, futureInstallFact: true }],
    });

    const answer = await listConfigurationConnectorInstalls(
      cloud,
      ENVIRONMENT_ID,
    );

    expect(answer).toEqual({ installs: [install] });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("GET");
    expect(new URL(requests[0]?.url ?? "https://invalid").pathname).toBe(
      `/api/v3/environments/${ENVIRONMENT_ID}/connector-installs`,
    );
    expect(requests[0]?.body).toBeNull();
  });

  it("refuses a list row that names another environment", async () => {
    const { cloud, requests } = cloudReturning({
      installs: [
        {
          id: "github:installation:opaque-7f4c",
          environmentId: "team-b",
          provider: "github",
          vendorAccountId: null,
          vendorAccountLabel: null,
          botAddress: "opaque-canonical-address",
          status: "connected",
          statusReason: null,
        },
      ],
    });

    const failure = await listConfigurationConnectorInstalls(
      cloud,
      ENVIRONMENT_ID,
    ).then(
      () => null,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(EnvironmentCloudError);
    expect(failure).toMatchObject({ kind: "invalid" });
    expect(requests).toHaveLength(1);
  });
});

describe("listConfigurationConnectorProviders", () => {
  it("requests the environment-scoped provider list and preserves server ids", async () => {
    const providers = [{ id: "github" }, { id: "webhook" }];
    const { cloud, requests } = cloudReturning({
      futurePage: true,
      providers: providers.map((provider) => ({
        ...provider,
        futureProviderFact: true,
      })),
    });

    const answer = await listConfigurationConnectorProviders(
      cloud,
      ENVIRONMENT_ID,
    );

    expect(answer.providers).toEqual(providers);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("GET");
    expect(new URL(requests[0]?.url ?? "https://invalid").pathname).toBe(
      `/api/v3/environments/${ENVIRONMENT_ID}/connector-install-providers`,
    );
    expect(requests[0]?.body).toBeNull();
  });

  it("accepts an empty server-supplied provider list", async () => {
    const { cloud } = cloudReturning({ providers: [] });

    await expect(
      listConfigurationConnectorProviders(cloud, ENVIRONMENT_ID),
    ).resolves.toEqual({ providers: [] });
  });
});

describe("listConfigurationConnectors", () => {
  it("reads GitHub selections, offered tools, and hidden Slack snapshots from the scoped route", async () => {
    const response = {
      connectors: [
        {
          catalogueId: "github",
          tools: {
            status: "connected",
            serverId: MCP_SERVER_ID,
            futureToolsFact: true,
          },
          events: {
            kind: "managed_elsewhere",
            status: "connected",
            installs: [],
          },
          actionSnapshot: githubActionSnapshot,
          futureConnectorFact: true,
        },
        {
          catalogueId: "linear",
          tools: { status: "disconnected", serverId: null },
          events: null,
          actionSnapshot: noActionSnapshot,
        },
        {
          catalogueId: "slack",
          tools: null,
          events: { status: "connected", installs: [slackInstall] },
          actionSnapshot: slackActionSnapshot,
        },
      ],
    } as const;
    const { cloud, requests } = cloudReturning({
      ...response,
      futurePage: true,
      connectors: response.connectors.map((connector) => ({
        ...connector,
        events:
          connector.events === null
            ? null
            : {
                ...connector.events,
                futureEventsFact: true,
                installs: connector.events.installs.map((row) => ({
                  ...row,
                  futureInstallFact: true,
                })),
              },
      })),
    });

    await expect(
      listConfigurationConnectors(cloud, ENVIRONMENT_ID),
    ).resolves.toEqual({
      connectors: [
        {
          catalogueId: "github",
          tools: { status: "connected", serverId: MCP_SERVER_ID },
          events: {
            kind: "managed_elsewhere",
            status: "connected",
            installs: [],
          },
          actionSnapshot: githubActionSnapshot,
        },
        {
          catalogueId: "linear",
          tools: { status: "disconnected", serverId: null },
          events: null,
          actionSnapshot: noActionSnapshot,
        },
        {
          catalogueId: "slack",
          tools: null,
          events: { status: "connected", installs: [slackInstall] },
          actionSnapshot: slackActionSnapshot,
        },
      ],
    });

    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("GET");
    expect(new URL(requests[0]?.url ?? "https://invalid").pathname).toBe(
      `/api/v3/environments/${ENVIRONMENT_ID}/connector-services`,
    );
    expect(requests[0]?.body).toBeNull();
  });

  it("refuses a direct Slack install from another environment after reading its matching snapshot", async () => {
    const { cloud, requests } = cloudReturning({
      connectors: [
        {
          catalogueId: "slack",
          tools: { status: "connected", serverId: MCP_SERVER_ID },
          events: {
            status: "connected",
            installs: [{ ...slackInstall, environmentId: "team-b" }],
          },
          actionSnapshot: slackActionSnapshot,
        },
      ],
    });

    const failure = await listConfigurationConnectors(
      cloud,
      ENVIRONMENT_ID,
    ).then(
      () => null,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(EnvironmentCloudError);
    expect(failure).toMatchObject({ kind: "invalid" });
    expect(requests).toHaveLength(1);
  });

  it.each([
    {
      catalogueId: "github",
      tools: null,
      events: null,
      actionSnapshot: noActionSnapshot,
    },
    {
      catalogueId: "github",
      tools: { status: "connected", serverId: MCP_SERVER_ID },
      events: null,
      actionSnapshot: {
        tools: { ...toolsSnapshot, serverId: OTHER_SERVER_ID },
        install: null,
      },
    },
    {
      catalogueId: "github",
      tools: null,
      events: { status: "connected", installs: [] },
      actionSnapshot: noActionSnapshot,
    },
    {
      catalogueId: "slack",
      tools: null,
      events: { status: "disconnected", installs: [slackInstall] },
      actionSnapshot: slackActionSnapshot,
    },
    {
      catalogueId: "slack",
      tools: null,
      events: {
        status: "connected",
        installs: [slackInstall, { ...slackInstall, id: OTHER_SERVER_ID }],
      },
      actionSnapshot: slackActionSnapshot,
    },
    {
      catalogueId: "slack",
      tools: { status: "disconnected", serverId: null },
      events: { status: "connected", installs: [slackInstall] },
      actionSnapshot: slackActionSnapshot,
    },
  ])(
    "rejects a combined row that violates its offered-part or event contract",
    async (connector) => {
      const { cloud, requests } = cloudReturning({ connectors: [connector] });

      const failure = await listConfigurationConnectors(
        cloud,
        ENVIRONMENT_ID,
      ).then(
        () => null,
        (error: unknown) => error,
      );

      expect(failure).toBeInstanceOf(EnvironmentCloudError);
      expect(failure).toMatchObject({ kind: "unavailable" });
      expect(requests).toHaveLength(1);
    },
  );
});
