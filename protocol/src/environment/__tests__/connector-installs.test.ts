import { describe, expect, it } from "vitest";
import {
  connectorInstallListResponseSchema,
  connectorInstallListResponseReaderSchema,
  connectorInstallProvidersResponseSchema,
  connectorInstallProvidersResponseReaderSchema,
  connectorInstallSummarySchema,
  environmentConnectorsResponseSchema,
  environmentConnectorsResponseReaderSchema,
} from "@traycer/protocol/environment/connector-installs";

const MCP_SERVER_ID = "550e8400-e29b-41d4-a716-446655440000";

const install = {
  id: "github:installation:opaque-7f4c",
  environmentId: "environment-1",
  provider: "github",
  vendorAccountId: "vendor-account-1",
  vendorAccountLabel: "Example workspace",
  botAddress: "canonical-bot-address",
  status: "connected",
  statusReason: null,
} as const;

describe("credential-free connector install list", () => {
  it("accepts opaque install ids and each public status with nullable bot address", () => {
    expect(connectorInstallSummarySchema.parse(install)).toEqual(install);
    expect(
      connectorInstallSummarySchema.parse({ ...install, botAddress: null })
        .botAddress,
    ).toBeNull();
    for (const status of [
      "connected",
      "awaiting_approval",
      "disconnected",
    ] as const) {
      expect(
        connectorInstallSummarySchema.parse({ ...install, status }).status,
      ).toBe(status);
    }
    expect(
      connectorInstallSummarySchema.safeParse({ ...install, status: "error" })
        .success,
    ).toBe(false);
    expect(
      connectorInstallSummarySchema.safeParse({ ...install, botAddress: "" })
        .success,
    ).toBe(false);
  });

  it("parses the installs list shape and rejects credential-bearing or extra fields", () => {
    expect(
      connectorInstallListResponseSchema.parse({ installs: [install] }),
    ).toEqual({ installs: [install] });
    expect(
      connectorInstallListResponseSchema.safeParse({ installs: [] }).success,
    ).toBe(true);
    expect(
      connectorInstallListResponseSchema.safeParse({ install }).success,
    ).toBe(false);
    expect(
      connectorInstallListResponseSchema.safeParse({
        installs: [{ ...install, credentials: {} }],
      }).success,
    ).toBe(false);
    expect(
      connectorInstallListResponseSchema.safeParse({
        installs: [install],
        credentials: {},
      }).success,
    ).toBe(false);
  });
});

describe("credential-free combined environment connector response", () => {
  it("accepts both GitHub managed-elsewhere event states", () => {
    for (const status of ["connected", "disconnected"] as const) {
      const response = {
        connectors: [
          {
            catalogueId: "github",
            tools: null,
            events: { kind: "managed_elsewhere", status, installs: [] },
          },
        ],
      };
      expect(environmentConnectorsResponseSchema.parse(response)).toEqual(
        response,
      );
    }
  });

  it("preserves managed-elsewhere kind in tolerant reads and rejects other shapes", () => {
    const managed = {
      kind: "managed_elsewhere",
      status: "connected",
      installs: [],
    } as const;
    const additiveResponse = {
      futurePage: true,
      connectors: [
        {
          catalogueId: "github",
          tools: null,
          events: { ...managed, futureEventsFact: true },
          futureConnectorFact: true,
        },
      ],
    };
    expect(
      environmentConnectorsResponseReaderSchema.parse(additiveResponse),
    ).toEqual({
      connectors: [{ catalogueId: "github", tools: null, events: managed }],
    });

    for (const events of [
      { ...managed, installs: [install] },
      { ...managed, status: "awaiting_approval" },
      { ...managed, kind: "unknown" },
    ]) {
      expect(
        environmentConnectorsResponseSchema.safeParse({
          connectors: [{ catalogueId: "github", tools: null, events }],
        }).success,
      ).toBe(false);
    }
    expect(
      environmentConnectorsResponseSchema.safeParse({
        connectors: [{ catalogueId: "slack", tools: null, events: managed }],
      }).success,
    ).toBe(false);
  });

  it("preserves catalogue ids and offered tools and event status", () => {
    const response = {
      connectors: [
        {
          catalogueId: "github",
          tools: { status: "connected", serverId: MCP_SERVER_ID },
          events: {
            status: "connected",
            installs: [{ ...install, botAddress: null }],
          },
        },
        {
          catalogueId: "linear",
          tools: { status: "disconnected", serverId: null },
          events: null,
        },
      ],
    } as const;

    expect(environmentConnectorsResponseSchema.parse(response)).toEqual(
      response,
    );
  });

  it("requires a UUID server id for connected tools", () => {
    const connector = {
      catalogueId: "github",
      tools: { status: "connected", serverId: MCP_SERVER_ID },
      events: null,
    } as const;
    expect(
      environmentConnectorsResponseSchema.parse({ connectors: [connector] }),
    ).toEqual({ connectors: [connector] });
    expect(
      environmentConnectorsResponseSchema.parse({
        connectors: [
          {
            ...connector,
            tools: { status: "disconnected", serverId: null },
          },
        ],
      }),
    ).toMatchObject({
      connectors: [{ tools: { status: "disconnected", serverId: null } }],
    });
    expect(
      environmentConnectorsResponseSchema.safeParse({
        connectors: [
          {
            ...connector,
            tools: { status: "connected", serverId: null },
          },
        ],
      }).success,
    ).toBe(false);
    for (const serverId of ["mcp-server-1", ""]) {
      expect(
        environmentConnectorsResponseSchema.safeParse({
          connectors: [
            { ...connector, tools: { status: "connected", serverId } },
          ],
        }).success,
      ).toBe(false);
    }
  });

  it("requires at least one offered tools or events part", () => {
    expect(
      environmentConnectorsResponseSchema.safeParse({
        connectors: [{ catalogueId: "github", tools: null, events: null }],
      }).success,
    ).toBe(false);
  });

  it("limits environment events to one install with matching status", () => {
    const connector = {
      catalogueId: "github",
      tools: null,
      events: { status: "disconnected", installs: [] },
    } as const;
    expect(
      environmentConnectorsResponseSchema.parse({ connectors: [connector] }),
    ).toEqual({ connectors: [connector] });

    const connectedInstall = { ...install, botAddress: null };
    expect(
      environmentConnectorsResponseSchema.safeParse({
        connectors: [
          {
            ...connector,
            events: { status: "connected", installs: [connectedInstall] },
          },
        ],
      }).success,
    ).toBe(true);
    for (const events of [
      { status: "connected", installs: [] },
      { status: "disconnected", installs: [connectedInstall] },
      {
        status: "connected",
        installs: [connectedInstall, { ...connectedInstall, id: "github:2" }],
      },
    ]) {
      expect(
        environmentConnectorsResponseSchema.safeParse({
          connectors: [{ ...connector, events }],
        }).success,
      ).toBe(false);
    }
  });

  it("rejects credentials from combined connector and nested install summaries", () => {
    expect(
      environmentConnectorsResponseSchema.safeParse({
        connectors: [
          {
            catalogueId: "github",
            tools: null,
            events: {
              status: "connected",
              installs: [],
            },
            credentials: { token: "never public" },
          },
        ],
      }).success,
    ).toBe(false);
    expect(
      environmentConnectorsResponseSchema.safeParse({
        connectors: [
          {
            catalogueId: "github",
            tools: null,
            events: {
              status: "connected",
              installs: [
                { ...install, credentials: { token: "never public" } },
              ],
            },
          },
        ],
      }).success,
    ).toBe(false);
  });

  it("strips additive fields from response readers and keeps serializers strict", () => {
    const installWithAddition = { ...install, futureInstallFact: true };
    expect(
      connectorInstallListResponseReaderSchema.parse({
        futurePage: true,
        installs: [installWithAddition],
      }),
    ).toEqual({ installs: [install] });
    expect(
      connectorInstallListResponseSchema.safeParse({
        futurePage: true,
        installs: [install],
      }).success,
    ).toBe(false);

    expect(
      connectorInstallProvidersResponseReaderSchema.parse({
        futurePage: true,
        providers: [{ id: "github", futureProviderFact: true }],
      }),
    ).toEqual({ providers: [{ id: "github" }] });
    expect(
      connectorInstallProvidersResponseSchema.safeParse({
        providers: [{ id: "github", futureProviderFact: true }],
      }).success,
    ).toBe(false);

    const connector = {
      catalogueId: "github",
      tools: {
        status: "connected",
        serverId: MCP_SERVER_ID,
        futureToolsFact: true,
      },
      events: {
        status: "connected",
        installs: [{ ...install, botAddress: null, futureInstallFact: true }],
        futureEventsFact: true,
      },
      futureConnectorFact: true,
    };
    expect(
      environmentConnectorsResponseReaderSchema.parse({
        connectors: [connector],
        futurePage: true,
      }),
    ).toEqual({
      connectors: [
        {
          catalogueId: "github",
          tools: { status: "connected", serverId: MCP_SERVER_ID },
          events: {
            status: "connected",
            installs: [{ ...install, botAddress: null }],
          },
        },
      ],
    });
    expect(
      environmentConnectorsResponseSchema.safeParse({
        connectors: [connector],
      }).success,
    ).toBe(false);
  });
});
