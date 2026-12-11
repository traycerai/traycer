import { describe, expect, it } from "vitest";
import {
  connectorInstallListResponseSchema,
  connectorInstallSummarySchema,
  environmentConnectorsResponseSchema,
} from "@traycer/protocol/environment/connector-installs";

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
  it("preserves catalogue ids and offered tools and event status", () => {
    const response = {
      connectors: [
        {
          catalogueId: "github",
          tools: { status: "connected", serverId: "mcp-server-1" },
          events: {
            status: "awaiting_approval",
            installs: [install],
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

  it("requires a nonempty server id for connected tools", () => {
    const connector = {
      catalogueId: "github",
      tools: { status: "connected", serverId: "mcp-server-1" },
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
    expect(
      environmentConnectorsResponseSchema.safeParse({
        connectors: [
          { ...connector, tools: { status: "connected", serverId: "" } },
        ],
      }).success,
    ).toBe(false);
  });

  it("requires at least one offered tools or events part", () => {
    expect(
      environmentConnectorsResponseSchema.safeParse({
        connectors: [{ catalogueId: "github", tools: null, events: null }],
      }).success,
    ).toBe(false);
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
});
