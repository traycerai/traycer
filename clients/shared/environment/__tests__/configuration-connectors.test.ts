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
  it("requests combined connector status from the scoped environment route", async () => {
    const response = {
      connectors: [
        {
          catalogueId: "github",
          tools: {
            status: "connected",
            serverId: MCP_SERVER_ID,
            futureToolsFact: true,
          },
          events: { status: "connected", installs: [install] },
          futureConnectorFact: true,
        },
        {
          catalogueId: "linear",
          tools: { status: "disconnected", serverId: null },
          events: null,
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
          events: { status: "connected", installs: [install] },
        },
        {
          catalogueId: "linear",
          tools: { status: "disconnected", serverId: null },
          events: null,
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

  it("refuses a nested install scoped to another environment", async () => {
    const { cloud, requests } = cloudReturning({
      connectors: [
        {
          catalogueId: "github",
          tools: null,
          events: {
            status: "connected",
            installs: [{ ...install, environmentId: "team-b" }],
          },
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
    },
    {
      catalogueId: "github",
      tools: { status: "connected", serverId: null },
      events: null,
    },
    {
      catalogueId: "github",
      tools: null,
      events: { status: "connected", installs: [] },
    },
    {
      catalogueId: "github",
      tools: null,
      events: { status: "disconnected", installs: [install] },
    },
    {
      catalogueId: "github",
      tools: null,
      events: {
        status: "connected",
        installs: [install, { ...install, id: "github:installation:second" }],
      },
    },
  ])(
    "rejects a combined row that violates the offered-part contract",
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
