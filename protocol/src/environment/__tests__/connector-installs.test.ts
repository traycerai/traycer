import { describe, expect, it } from "vitest";
import {
  connectorInstallListResponseSchema,
  connectorInstallListResponseReaderSchema,
  connectorInstallProvidersResponseSchema,
  connectorInstallProvidersResponseReaderSchema,
  connectorInstallStatusSchema,
  connectorInstallSummarySchema,
  connectorServiceConnection,
  endedToolsServerId,
  CONNECTOR_ACCESS_ENDED,
  sentryWaitingReason,
  sentryConnectorInstallStartResponseSchema,
  sentryConnectorInstallStartResponseReaderSchema,
  environmentConnectorSummarySchema,
  environmentConnectorsResponseSchema,
  environmentConnectorsResponseReaderSchema,
  githubAccountRefusalLine,
  githubConnectorInstallStartBodySchema,
  githubConnectorInstallStartResponseSchema,
  githubPersonLinkResponseReaderSchema,
  githubPersonLinkStartBodySchema,
  githubPersonUnlinkBodySchema,
  githubPersonUnlinkResponseReaderSchema,
  githubUnlinkCost,
  GITHUB_UNLINK_COST,
  githubStandsConnected,
  sharedJiraNeedsSignIn,
  type GithubConnectorAccount,
} from "@traycer/protocol/environment/connector-installs";

import {
  GITHUB_LINK_ID,
  GITHUB_SELECTION_VERSION,
  githubAccount,
} from "./github-fixtures";

const MCP_SERVER_ID = "550e8400-e29b-41d4-a716-446655440000";
const OTHER_SERVER_ID = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
const INSTALL_KEY = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const OTHER_INSTALL_KEY = "6ba7b810-9dad-41d1-80b4-00c04fd430c8";
const OWNERSHIP_GENERATION = "9b2f5c1e-3a4d-4e6f-8a7b-1c2d3e4f5a6b";
const PRESS_ID = "b7ef6b57-a84b-4c89-9b97-05a08e01b01a";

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

const noSnapshot = { tools: null, install: null } as const;
const toolsSnapshot = {
  serverId: MCP_SERVER_ID,
  updatedAt: "2026-12-12T08:30:00.000Z",
} as const;
const installSnapshot = {
  installKey: INSTALL_KEY,
  ownershipGeneration: OWNERSHIP_GENERATION,
  credentialRevision: 3,
} as const;
// Direct installs are non-GitHub; their combined-read id is the snapshot's installKey.
const slackInstall = {
  ...install,
  id: INSTALL_KEY,
  provider: "slack",
  botAddress: null,
} as const;
const slackConnector = {
  catalogueId: "slack",
  tools: { status: "connected", serverId: MCP_SERVER_ID },
  events: { status: "connected", installs: [slackInstall] },
  actionSnapshot: { tools: toolsSnapshot, install: installSnapshot },
} as const;

const awaitingGithubAccount = {
  ...githubAccount,
  linkId: "6f9c3152-a81c-48fb-96b0-d99b5229e064",
  installKey: null,
  accountLogin: null,
  accountType: null,
  status: "awaiting_approval",
  statusReason: "approval pending",
  repositorySelection: null,
  repositoryCount: null,
  manageUrl: null,
  toolsServerId: null,
} as const;

const disconnectedGithubAccount = {
  ...githubAccount,
  linkId: "57810fa0-28d5-44fa-9e30-5d2a562678d2",
  status: "disconnected",
} as const;

function githubSummary(
  accounts: readonly GithubConnectorAccount[],
  status: "connected" | "awaiting_approval" | "disconnected",
) {
  return {
    catalogueId: "github",
    tools: null,
    events: { kind: "github_accounts", status, installs: [] },
    actionSnapshot: noSnapshot,
    github: {
      selectionVersion: GITHUB_SELECTION_VERSION,
      personLinked: true,
      accounts,
    },
  };
}

const signIn = {
  status: "linked",
  login: "samlee",
  version: GITHUB_SELECTION_VERSION,
  severalUsers: false,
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
            actionSnapshot: noSnapshot,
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
          actionSnapshot: noSnapshot,
          futureConnectorFact: true,
        },
      ],
    };
    expect(
      environmentConnectorsResponseReaderSchema.parse(additiveResponse),
    ).toEqual({
      connectors: [
        {
          catalogueId: "github",
          tools: null,
          events: managed,
          actionSnapshot: noSnapshot,
        },
      ],
    });

    for (const events of [
      { ...managed, installs: [{ ...install, botAddress: null }] },
      { ...managed, status: "awaiting_approval" },
      { ...managed, kind: "unknown" },
    ]) {
      expect(
        environmentConnectorsResponseSchema.safeParse({
          connectors: [
            {
              catalogueId: "github",
              tools: null,
              events,
              actionSnapshot: noSnapshot,
            },
          ],
        }).success,
      ).toBe(false);
    }
    expect(
      environmentConnectorsResponseSchema.safeParse({
        connectors: [
          {
            catalogueId: "slack",
            tools: null,
            events: managed,
            actionSnapshot: noSnapshot,
          },
        ],
      }).success,
    ).toBe(false);
  });

  it("preserves catalogue ids and offered tools and event status", () => {
    const response = {
      connectors: [
        {
          catalogueId: "github",
          tools: { status: "connected", serverId: MCP_SERVER_ID },
          events: null,
          actionSnapshot: { tools: toolsSnapshot, install: null },
        },
        slackConnector,
        {
          catalogueId: "linear",
          tools: { status: "disconnected", serverId: null },
          events: null,
          actionSnapshot: noSnapshot,
        },
      ],
    } as const;

    expect(environmentConnectorsResponseSchema.parse(response)).toEqual(
      response,
    );
  });

  it("only marks an unlisted tools server when the snapshot names it and tools aren't offered", () => {
    const hidden = { ...slackConnector, tools: null, toolsServerHidden: true };
    for (const schema of [
      environmentConnectorsResponseSchema,
      environmentConnectorsResponseReaderSchema,
    ]) {
      expect(schema.parse({ connectors: [hidden] })).toEqual({
        connectors: [hidden],
      });
      for (const row of [
        { ...hidden, tools: slackConnector.tools },
        {
          ...hidden,
          actionSnapshot: { tools: null, install: installSnapshot },
        },
      ])
        expect(schema.safeParse({ connectors: [row] }).success).toBe(false);
    }
  });

  it("allows hidden Slack tools to retain their canonical snapshot", () => {
    const hiddenSlackTools = { ...slackConnector, tools: null };
    for (const schema of [
      environmentConnectorsResponseSchema,
      environmentConnectorsResponseReaderSchema,
    ]) {
      expect(schema.parse({ connectors: [hiddenSlackTools] })).toEqual({
        connectors: [hiddenSlackTools],
      });
    }
  });

  it("requires offered tools with no server to have no tools snapshot", () => {
    const disconnected = {
      ...slackConnector,
      tools: { status: "disconnected", serverId: null },
    } as const;
    for (const schema of [
      environmentConnectorsResponseSchema,
      environmentConnectorsResponseReaderSchema,
    ]) {
      expect(schema.safeParse({ connectors: [disconnected] }).success).toBe(
        false,
      );
      const withoutToolsSnapshot = {
        ...disconnected,
        actionSnapshot: { ...disconnected.actionSnapshot, tools: null },
      };
      expect(schema.parse({ connectors: [withoutToolsSnapshot] })).toEqual({
        connectors: [withoutToolsSnapshot],
      });
    }
  });

  it("requires a UUID server id for connected tools", () => {
    const connector = {
      catalogueId: "github",
      tools: { status: "connected", serverId: MCP_SERVER_ID },
      events: null,
      actionSnapshot: { tools: toolsSnapshot, install: null },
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
            actionSnapshot: noSnapshot,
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
        connectors: [
          {
            catalogueId: "github",
            tools: null,
            events: null,
            actionSnapshot: noSnapshot,
          },
        ],
      }).success,
    ).toBe(false);
  });

  it("limits environment events to one install with matching status", () => {
    const connector = {
      catalogueId: "slack",
      tools: null,
      events: { status: "disconnected", installs: [] },
      actionSnapshot: noSnapshot,
    } as const;
    expect(
      environmentConnectorsResponseSchema.parse({ connectors: [connector] }),
    ).toEqual({ connectors: [connector] });

    const connectedSnapshot = { tools: null, install: installSnapshot };
    expect(
      environmentConnectorsResponseSchema.safeParse({
        connectors: [
          {
            ...connector,
            events: { status: "connected", installs: [slackInstall] },
            actionSnapshot: connectedSnapshot,
          },
        ],
      }).success,
    ).toBe(true);
    for (const { events, actionSnapshot } of [
      {
        events: { status: "connected", installs: [] },
        actionSnapshot: noSnapshot,
      },
      {
        events: { status: "disconnected", installs: [slackInstall] },
        actionSnapshot: connectedSnapshot,
      },
      {
        events: {
          status: "connected",
          installs: [slackInstall, { ...slackInstall, id: OTHER_INSTALL_KEY }],
        },
        actionSnapshot: connectedSnapshot,
      },
    ]) {
      expect(
        environmentConnectorsResponseSchema.safeParse({
          connectors: [{ ...connector, events, actionSnapshot }],
        }).success,
      ).toBe(false);
    }
  });

  it("requires a strict action snapshot on every connector", () => {
    const { actionSnapshot: _omitted, ...withoutSnapshot } = slackConnector;
    for (const schema of [
      environmentConnectorsResponseSchema,
      environmentConnectorsResponseReaderSchema,
    ]) {
      expect(schema.safeParse({ connectors: [slackConnector] }).success).toBe(
        true,
      );
      expect(schema.safeParse({ connectors: [withoutSnapshot] }).success).toBe(
        false,
      );
      expect(
        schema.safeParse({
          connectors: [
            {
              ...slackConnector,
              actionSnapshot: { tools: toolsSnapshot },
            },
          ],
        }).success,
      ).toBe(false);
    }
    expect(
      environmentConnectorsResponseSchema.safeParse({
        connectors: [
          {
            ...slackConnector,
            actionSnapshot: { ...slackConnector.actionSnapshot, extra: true },
          },
        ],
      }).success,
    ).toBe(false);
  });

  it("ties the action snapshot to the selected tools server and install", () => {
    const githubWithInstallSnapshot = {
      catalogueId: "github",
      tools: { status: "connected", serverId: MCP_SERVER_ID },
      events: null,
      actionSnapshot: { tools: toolsSnapshot, install: installSnapshot },
    };
    const inconsistent = [
      {
        ...slackConnector,
        actionSnapshot: { tools: null, install: installSnapshot },
      },
      {
        ...slackConnector,
        actionSnapshot: {
          tools: { ...toolsSnapshot, serverId: OTHER_SERVER_ID },
          install: installSnapshot,
        },
      },
      {
        ...slackConnector,
        tools: { status: "disconnected", serverId: MCP_SERVER_ID },
        actionSnapshot: { tools: null, install: installSnapshot },
      },
      {
        ...slackConnector,
        actionSnapshot: { tools: toolsSnapshot, install: null },
      },
      {
        ...slackConnector,
        actionSnapshot: {
          tools: toolsSnapshot,
          install: { ...installSnapshot, installKey: OTHER_INSTALL_KEY },
        },
      },
      {
        ...slackConnector,
        events: { status: "disconnected", installs: [] },
      },
      githubWithInstallSnapshot,
    ];
    for (const connector of inconsistent) {
      for (const schema of [
        environmentConnectorsResponseSchema,
        environmentConnectorsResponseReaderSchema,
      ]) {
        expect(schema.safeParse({ connectors: [connector] }).success).toBe(
          false,
        );
      }
    }

    // A retained install snapshot stays valid when the events part is not offered.
    const retainedInstall = { ...slackConnector, events: null };
    for (const schema of [
      environmentConnectorsResponseSchema,
      environmentConnectorsResponseReaderSchema,
    ]) {
      expect(schema.safeParse({ connectors: [retainedInstall] }).success).toBe(
        true,
      );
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
              status: "disconnected",
              installs: [],
            },
            actionSnapshot: noSnapshot,
            credentials: { token: "never public" },
          },
        ],
      }).success,
    ).toBe(false);
    expect(
      environmentConnectorsResponseSchema.safeParse({
        connectors: [
          {
            ...slackConnector,
            events: {
              status: "connected",
              installs: [
                { ...slackInstall, credentials: { token: "never public" } },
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
      catalogueId: "slack",
      tools: {
        status: "connected",
        serverId: MCP_SERVER_ID,
        futureToolsFact: true,
      },
      events: {
        status: "connected",
        installs: [{ ...slackInstall, futureInstallFact: true }],
        futureEventsFact: true,
      },
      actionSnapshot: {
        tools: { ...toolsSnapshot, futureToolsSnapshotFact: true },
        install: { ...installSnapshot, futureInstallSnapshotFact: true },
        futureSnapshotFact: true,
      },
      futureConnectorFact: true,
    };
    expect(
      environmentConnectorsResponseReaderSchema.parse({
        connectors: [connector],
        futurePage: true,
      }),
    ).toEqual({ connectors: [slackConnector] });
    expect(
      environmentConnectorsResponseSchema.safeParse({
        connectors: [connector],
      }).success,
    ).toBe(false);
  });
});

describe("an install whose sign-in the service ended", () => {
  it("keeps the ended access on the row, still connected", () => {
    const connector = {
      ...slackConnector,
      events: {
        status: "connected",
        installs: [{ ...slackInstall, access: "ended" }],
      },
    } as const;

    expect(
      environmentConnectorsResponseReaderSchema.parse({
        connectors: [connector],
      }),
    ).toEqual({ connectors: [connector] });
    const list = { installs: connector.events.installs };
    expect(connectorInstallListResponseReaderSchema.parse(list)).toEqual(list);
  });

  it("drops a later server's access, which the writer refuses, and keeps the list", () => {
    const later = { ...slackInstall, access: "revoked" };
    const list = { installs: [later] };
    const services = {
      connectors: [
        {
          ...slackConnector,
          events: { status: "connected", installs: [later] },
        },
      ],
    };

    expect(connectorInstallListResponseSchema.safeParse(list).success).toBe(
      false,
    );
    expect(
      environmentConnectorsResponseSchema.safeParse(services).success,
    ).toBe(false);
    expect(connectorInstallListResponseReaderSchema.parse(list)).toEqual({
      installs: [slackInstall],
    });
    expect(environmentConnectorsResponseReaderSchema.parse(services)).toEqual({
      connectors: [
        {
          ...slackConnector,
          events: { status: "connected", installs: [slackInstall] },
        },
      ],
    });
  });
});

describe("the Teams row's add-to-team link", () => {
  const row = {
    catalogueId: "teams",
    tools: null,
    events: {
      status: "awaiting_approval",
      installs: [
        {
          ...install,
          id: INSTALL_KEY,
          provider: "teams",
          botAddress: null,
          status: "awaiting_approval",
        },
      ],
    },
    actionSnapshot: { tools: null, install: installSnapshot },
  } as const;
  const link =
    "https://teams.microsoft.com/l/app/7c9e6679?tenantId=vendor-account-1";
  const elsewhere = "https://teams.microsoft.com.example.test/l/app/7c9e6679";

  it("is accepted by the strict schema on Teams' own host and refused on another", () => {
    const response = { connectors: [{ ...row, teamsAddUrl: link }] };
    expect(environmentConnectorsResponseSchema.parse(response)).toEqual(
      response,
    );
    expect(
      environmentConnectorsResponseSchema.safeParse({
        connectors: [{ ...row, teamsAddUrl: elsewhere }],
      }).success,
    ).toBe(false);
  });

  it("is kept by the reader when good", () => {
    const response = { connectors: [{ ...row, teamsAddUrl: link }] };
    expect(environmentConnectorsResponseReaderSchema.parse(response)).toEqual(
      response,
    );
  });

  it.each([
    { label: "on another host", teamsAddUrl: elsewhere },
    { label: "not a string", teamsAddUrl: 7 },
  ])(
    "is dropped by the reader when $label, keeping the row",
    ({ teamsAddUrl }) => {
      expect(
        environmentConnectorsResponseReaderSchema.parse({
          connectors: [{ ...row, teamsAddUrl }],
        }),
      ).toEqual({ connectors: [row] });
    },
  );
});

describe("the Linear row's own facts", () => {
  const row = {
    catalogueId: "linear",
    tools: null,
    events: {
      status: "connected",
      installs: [
        {
          ...install,
          id: INSTALL_KEY,
          provider: "linear",
          botAddress: null,
          status: "connected",
        },
      ],
    },
    actionSnapshot: { tools: null, install: installSnapshot },
  } as const;
  const linear = {
    workspaceUrlKey: "acme",
    adminWait: { expiresAt: "2026-12-12T00:00:00Z", mine: true },
  };

  function read(sent: unknown): unknown {
    return environmentConnectorsResponseReaderSchema.parse({
      connectors: [{ ...row, linear: sent }],
    });
  }

  it("reach the reader, lose an unknown key, and cost only themselves when malformed", () => {
    expect(read(linear)).toStrictEqual({ connectors: [{ ...row, linear }] });
    expect(
      read({
        ...linear,
        later: true,
        adminWait: { ...linear.adminWait, later: true },
      }),
    ).toStrictEqual({ connectors: [{ ...row, linear }] });
    expect(read({ ...linear, workspaceUrlKey: 7 })).toEqual({
      connectors: [row],
    });
  });
});

describe("GitHub account connector summaries", () => {
  it("aggregates every account status, giving connected precedence over approval", () => {
    const cases = [
      {
        accounts: [
          githubAccount,
          awaitingGithubAccount,
          disconnectedGithubAccount,
        ],
        status: "connected",
      },
      {
        accounts: [awaitingGithubAccount, disconnectedGithubAccount],
        status: "awaiting_approval",
      },
      { accounts: [disconnectedGithubAccount], status: "disconnected" },
      { accounts: [], status: "disconnected" },
    ] as const;

    for (const { accounts, status } of cases) {
      const connector = githubSummary(accounts, status);
      expect(environmentConnectorSummarySchema.parse(connector)).toEqual(
        connector,
      );
    }
    for (const { accounts, status } of cases) {
      const wrongStatus = status === "connected" ? "disconnected" : "connected";
      expect(
        environmentConnectorSummarySchema.safeParse(
          githubSummary(accounts, wrongStatus),
        ).success,
      ).toBe(false);
    }
  });

  it("keeps a statusReason this reader does not know, since the wire reason is an open string", () => {
    const future = { ...githubAccount, statusReason: "github_new_reason" };
    const summary = githubSummary([future], "connected");

    expect(
      environmentConnectorsResponseReaderSchema.parse({
        connectors: [summary],
      }),
    ).toEqual({ connectors: [summary] });
  });

  it("keeps an optional viewerCanFinish boolean for producers and readers", () => {
    for (const viewerCanFinish of [true, false]) {
      const account = { ...awaitingGithubAccount, viewerCanFinish };
      const summary = githubSummary([account], "awaiting_approval");

      expect(environmentConnectorSummarySchema.parse(summary)).toEqual(summary);
      expect(
        environmentConnectorsResponseReaderSchema.parse({
          connectors: [
            {
              ...summary,
              github: {
                ...summary.github,
                accounts: [{ ...account, futureAccountFact: true }],
              },
            },
          ],
        }),
      ).toEqual({ connectors: [summary] });
    }
    const absent = githubSummary([awaitingGithubAccount], "awaiting_approval");
    expect(environmentConnectorSummarySchema.parse(absent)).toEqual(absent);
    expect(
      environmentConnectorSummarySchema.safeParse({
        ...absent,
        github: {
          ...absent.github,
          accounts: [{ ...awaitingGithubAccount, viewerCanFinish: "no" }],
        },
      }).success,
    ).toBe(false);
  });

  it("keeps an optional viewerLogin beside personLinked for producers and readers", () => {
    const summary = githubSummary([githubAccount], "connected");
    const named = {
      ...summary,
      github: { ...summary.github, viewerLogin: "octo-9" },
    };

    expect(environmentConnectorSummarySchema.parse(named)).toEqual(named);
    expect(
      environmentConnectorsResponseReaderSchema.parse({
        connectors: [
          {
            ...named,
            github: { ...named.github, futureGithubFact: true },
          },
        ],
      }),
    ).toEqual({ connectors: [named] });
    expect(environmentConnectorSummarySchema.parse(summary)).toEqual(summary);
    expect(
      environmentConnectorSummarySchema.safeParse({
        ...summary,
        github: { ...summary.github, viewerLogin: 9 },
      }).success,
    ).toBe(false);
  });

  it("strips additive account-list fields for readers while strict serializers reject them", () => {
    const summary = githubSummary([githubAccount], "connected");
    const additive = {
      ...summary,
      futureConnectorFact: true,
      events: { ...summary.events, futureEventsFact: true },
      github: {
        ...summary.github,
        futureGithubFact: true,
        accounts: [{ ...githubAccount, futureAccountFact: true }],
      },
    };

    expect(
      environmentConnectorsResponseReaderSchema.parse({
        connectors: [additive],
        futurePage: true,
      }),
    ).toEqual({ connectors: [summary] });
    expect(
      environmentConnectorsResponseSchema.safeParse({ connectors: [additive] })
        .success,
    ).toBe(false);
  });

  it("keeps the sign-in and an account's details for producers and readers", () => {
    const summary = githubSummary(
      [
        {
          ...githubAccount,
          reason: "person_left",
          personName: "Sam Lee",
          alsoIn: ["Launch"],
          viewerRepositoryCount: 1,
          ownerLink: "https://traycer.ai/connect/github/acme-team/acme",
          installationId: "41",
        },
      ],
      "connected",
    );
    const signedIn = {
      ...summary,
      github: { ...summary.github, signIn },
    };

    expect(environmentConnectorSummarySchema.parse(signedIn)).toEqual(signedIn);
    expect(
      environmentConnectorsResponseReaderSchema.parse({
        connectors: [
          {
            ...signedIn,
            github: {
              ...signedIn.github,
              signIn: { ...signIn, futureSignInFact: true },
            },
          },
        ],
      }),
    ).toEqual({ connectors: [signedIn] });
  });

  it.each([
    ["an unknown status", { ...signIn, status: "expired" }],
    ["no version", { ...signIn, version: undefined }],
    ["a text in its place", "linked"],
  ])("reads a sign-in with %s as absent", (_label, bad) => {
    const summary = githubSummary([githubAccount], "connected");
    const sent = { ...summary, github: { ...summary.github, signIn: bad } };

    expect(environmentConnectorSummarySchema.safeParse(sent).success).toBe(
      false,
    );
    expect(
      environmentConnectorsResponseReaderSchema.parse({ connectors: [sent] }),
    ).toStrictEqual({
      connectors: [
        { ...summary, github: { ...summary.github, signIn: undefined } },
      ],
    });
  });

  it.each([
    ["reason", "a_later_reason"],
    ["personName", ""],
    ["alsoIn", [""]],
    ["viewerRepositoryCount", -1],
    ["ownerLink", "http://traycer.ai/connect/github/acme-team/acme"],
    ["installationId", "041"],
  ])("drops a bad %s and keeps the account", (field, value) => {
    const summary = githubSummary([githubAccount], "connected");
    const sent = githubSummary(
      [{ ...githubAccount, [field]: value }],
      "connected",
    );

    expect(environmentConnectorSummarySchema.safeParse(sent).success).toBe(
      false,
    );
    expect(
      environmentConnectorsResponseReaderSchema.parse({ connectors: [sent] }),
    ).toStrictEqual({
      connectors: [
        {
          ...summary,
          github: {
            ...summary.github,
            accounts: [{ ...githubAccount, [field]: undefined }],
          },
        },
      ],
    });
  });

  it("rejects malformed and crossed account-list shapes", () => {
    const summary = githubSummary([githubAccount], "connected");
    const malformed = [
      {
        ...summary,
        github: {
          ...summary.github,
          accounts: [
            {
              ...githubAccount,
              manageUrl: "https://github.com.attacker.test/path",
            },
          ],
        },
      },
      {
        ...summary,
        github: {
          ...summary.github,
          accounts: [{ ...githubAccount, repositoryCount: -1 }],
        },
      },
      { ...summary, tools: { status: "connected", serverId: MCP_SERVER_ID } },
      {
        ...summary,
        events: {
          kind: "github_accounts",
          status: "connected",
          installs: [install],
        },
      },
      { ...summary, actionSnapshot: { tools: toolsSnapshot, install: null } },
      { ...summary, catalogueId: "slack" },
    ];
    for (const connector of malformed) {
      expect(
        environmentConnectorSummarySchema.safeParse(connector).success,
      ).toBe(false);
    }
  });
});

describe("GitHub dashboard start and unlink contracts", () => {
  const snapshot = { tools: null, install: null };
  const dashboardInstall = {
    origin: "dashboard",
    selectionVersion: GITHUB_SELECTION_VERSION,
    actionSnapshot: snapshot,
  };
  const dashboardPersonLink = {
    origin: "dashboard",
    selectionVersion: GITHUB_SELECTION_VERSION,
  };

  it("accepts only the dashboard's strict install and person-link start bodies", () => {
    expect(
      githubConnectorInstallStartBodySchema.parse(dashboardInstall),
    ).toEqual(dashboardInstall);
    expect(githubPersonLinkStartBodySchema.parse(dashboardPersonLink)).toEqual(
      dashboardPersonLink,
    );
    for (const refused of [
      { ...dashboardInstall, origin: "app", pressId: PRESS_ID },
      { ...dashboardInstall, origin: "app" },
      { ...dashboardInstall, pressId: PRESS_ID },
      { ...dashboardInstall, futureStartFact: true },
    ]) {
      expect(
        githubConnectorInstallStartBodySchema.safeParse(refused).success,
      ).toBe(false);
    }
    for (const refused of [
      { ...dashboardPersonLink, origin: "app", pressId: PRESS_ID },
      { ...dashboardPersonLink, origin: "app" },
      { ...dashboardPersonLink, pressId: PRESS_ID },
      { ...dashboardPersonLink, futureStartFact: true },
    ]) {
      expect(githubPersonLinkStartBodySchema.safeParse(refused).success).toBe(
        false,
      );
    }
  });

  it.each([
    ["connect with no account", { trip: "connect" }, true],
    ["install on an account id", { trip: "install", accountId: "41" }, true],
    ["switch", { trip: "switch" }, true],
    ["look by account id", { trip: "look", accountId: "41" }, true],
    ["look by login", { trip: "look", accountLogin: "sam_acme" }, true],
    ["look by line", { trip: "look", linkId: GITHUB_LINK_ID }, true],
    ["look with no account", { trip: "look" }, false],
    ["an unknown trip", { trip: "remove" }, false],
    ["a zero account id", { trip: "install", accountId: "0" }, false],
    [
      "a login that is an address",
      { trip: "install", accountLogin: "acme/x" },
      false,
    ],
    ["an unknown field", { trip: "connect", prompt: "none" }, false],
  ])("takes a dashboard install start to %s: %j", (_label, github, valid) => {
    expect(
      githubConnectorInstallStartBodySchema.safeParse({
        ...dashboardInstall,
        github,
      }).success,
    ).toBe(valid);
  });

  it("refuses a dashboard start with both a link id and a trip", () => {
    expect(
      githubConnectorInstallStartBodySchema.safeParse({
        ...dashboardInstall,
        linkId: GITHUB_LINK_ID,
        github: { trip: "connect" },
      }).success,
    ).toBe(false);
  });

  it("returns exactly a GitHub-origin url from the dashboard start", () => {
    const url = "https://github.com/apps/traycer/installations/new";
    expect(githubConnectorInstallStartResponseSchema.parse({ url })).toEqual({
      url,
    });
    for (const refused of [
      { url, pressId: PRESS_ID },
      { url, pressId: PRESS_ID, expiresAtMs: 1_800_000_000_000 },
      { url: "https://github.com.attacker.test/install" },
      { url: "https://gitlab.com/apps/traycer/installations/new" },
    ]) {
      expect(
        githubConnectorInstallStartResponseSchema.safeParse(refused).success,
      ).toBe(false);
    }
  });

  it("keeps person unlink strict and projects additive response fields", () => {
    expect(
      githubPersonUnlinkBodySchema.parse({
        selectionVersion: GITHUB_SELECTION_VERSION,
      }),
    ).toEqual({ selectionVersion: GITHUB_SELECTION_VERSION });
    expect(
      githubPersonUnlinkBodySchema.safeParse({
        selectionVersion: GITHUB_SELECTION_VERSION,
        futureUnlinkFact: true,
      }).success,
    ).toBe(false);
    expect(
      githubPersonUnlinkResponseReaderSchema.parse({
        status: "unlinked",
        futureResultFact: true,
      }),
    ).toEqual({ status: "unlinked" });
  });
});

describe("how much of a service is connected", () => {
  const toolsStatuses = environmentConnectorSummarySchema.options[0].shape.tools
    .unwrap()
    .options.map((option) => option.shape.status.value);
  const table = [
    { tools: null, events: "connected", expected: "connected" },
    { tools: null, events: "awaiting_approval", expected: "partly_connected" },
    { tools: null, events: "disconnected", expected: "not_connected" },
    { tools: "connected", events: null, expected: "connected" },
    { tools: "connected", events: "connected", expected: "connected" },
    {
      tools: "connected",
      events: "awaiting_approval",
      expected: "partly_connected",
    },
    {
      tools: "connected",
      events: "disconnected",
      expected: "partly_connected",
    },
    { tools: "disconnected", events: null, expected: "not_connected" },
    {
      tools: "disconnected",
      events: "connected",
      expected: "partly_connected",
    },
    {
      tools: "disconnected",
      events: "awaiting_approval",
      expected: "partly_connected",
    },
    {
      tools: "disconnected",
      events: "disconnected",
      expected: "not_connected",
    },
  ] as const;

  it("decides every pair of part statuses the schema allows", () => {
    // A part that is not offered is null; a service offers at least one.
    const pairs = [null, ...toolsStatuses].flatMap((tools) =>
      [null, ...connectorInstallStatusSchema.options].flatMap((events) =>
        tools === null && events === null ? [] : [`${tools}/${events}`],
      ),
    );
    expect(table.map((row) => `${row.tools}/${row.events}`).sort()).toEqual(
      pairs.sort(),
    );
  });

  it.each(table)(
    "reads tools $tools with events $events as $expected",
    ({ tools, events, expected }) => {
      const summary = environmentConnectorSummarySchema.parse({
        catalogueId: "slack",
        tools:
          tools === null ? null : { status: tools, serverId: MCP_SERVER_ID },
        events:
          events === null
            ? null
            : {
                status: events,
                installs: [{ ...slackInstall, status: events }],
              },
        actionSnapshot: {
          tools: toolsSnapshot,
          install: events === null ? null : installSnapshot,
        },
      });
      expect(connectorServiceConnection(summary)).toBe(expected);
    },
  );
});

describe("the tools server that waits with an ended connection", () => {
  const ENDED = { ...slackInstall, access: "ended" };
  const REVOKED = {
    ...slackInstall,
    status: "disconnected",
    statusReason: "credential_revoked",
  };
  const DISCONNECTED = { ...REVOKED, statusReason: null };
  const SIGNED_IN = { status: "connected", serverId: MCP_SERVER_ID };

  it.each([
    ["GitLab ended", "gitlab", null, ENDED, MCP_SERVER_ID],
    ["Linear revoked", "linear", null, REVOKED, MCP_SERVER_ID],
    ["GitLab connected", "gitlab", null, slackInstall, null],
    ["Linear disconnected here", "linear", null, DISCONNECTED, null],
    ["tools signed in on their own", "gitlab", SIGNED_IN, ENDED, null],
    ["Slack, whose tools can be", "slack", null, REVOKED, null],
  ])("%s", (_name, catalogueId, tools, install, expected) => {
    const summary = environmentConnectorSummarySchema.parse({
      catalogueId,
      tools,
      events: { status: install.status, installs: [install] },
      actionSnapshot: { tools: toolsSnapshot, install: installSnapshot },
    });
    expect(endedToolsServerId(summary)).toBe(expected);
  });
});

describe("what the GitHub Unlink question says it ends", () => {
  it.each([
    [["Personal"], 1, "Bots and sandboxes in Personal lose access through it."],
    [
      ["Personal", "return-proof-1220"],
      2,
      "Bots and sandboxes in Personal and return-proof-1220 lose access through it.",
    ],
    [
      ["Personal", "return-proof-1220", "acme"],
      3,
      "Bots and sandboxes in Personal, return-proof-1220 and acme lose access through it.",
    ],
    [
      ["Personal", "return-proof-1220"],
      5,
      "Bots and sandboxes in Personal, return-proof-1220 and 3 more environments lose access through it.",
    ],
    [
      ["Personal"],
      2,
      "Bots and sandboxes in Personal and 1 more environment lose access through it.",
    ],
    [[], 2, "Bots and sandboxes in 2 environments lose access through it."],
    [[], 1, "Bots and sandboxes in 1 environment lose access through it."],
  ])("words %j of %i", (names, count, sentence) => {
    expect(githubUnlinkCost({ names, count })).toBe(sentence);
  });

  it("stays general without the field or without any environment", () => {
    expect(githubUnlinkCost(undefined)).toBe(GITHUB_UNLINK_COST);
    expect(githubUnlinkCost({ names: [], count: 0 })).toBe(GITHUB_UNLINK_COST);
  });

  const link = { login: "octo", version: GITHUB_SELECTION_VERSION };

  it("keeps the environments when reading", () => {
    const answer = {
      link: { ...link, environments: { names: ["Personal"], count: 1 } },
    };

    expect(githubPersonLinkResponseReaderSchema.parse(answer)).toEqual(answer);
  });

  it.each([
    ["no field", {}],
    ["a number for the field", { environments: 2 }],
    ["names that are no list", { environments: { names: "a", count: 1 } }],
    ["a negative count", { environments: { names: [], count: -1 } }],
  ])("reads an answer with %s as naming nothing", (_name, extra) => {
    const read = githubPersonLinkResponseReaderSchema.parse({
      link: { ...link, ...extra },
    });

    expect(read).toEqual({ link });
  });
});

describe("whether GitHub stands with the connected services", () => {
  it.each([
    ["a connected account", "connected", null, true],
    [
      "a suspended account",
      "disconnected",
      "github_installation_suspended",
      true,
    ],
    ["an unavailable account", "disconnected", "github_unavailable", true],
    ["a reproving account", "disconnected", "github_reproving", true],
    ["a request", "awaiting_approval", "github_install_requested", false],
    [
      "an approved request",
      "awaiting_approval",
      "github_install_approved",
      false,
    ],
    ["an account off for no reason", "disconnected", null, false],
    ["a reason not known here", "disconnected", "github_new_reason", false],
    [
      "a request with an account's reason",
      "awaiting_approval",
      "github_reproving",
      false,
    ],
  ] as const)(
    "says whether GitHub stands connected by %s",
    (_name, status, statusReason, stands) => {
      expect(githubStandsConnected([{ status, statusReason }])).toBe(stands);
    },
  );

  it("holds GitHub connected by any one account and by no account at all", () => {
    expect(
      githubStandsConnected([
        {
          status: "awaiting_approval",
          statusReason: "github_install_requested",
        },
        { status: "connected", statusReason: null },
      ]),
    ).toBe(true);
    expect(githubStandsConnected([])).toBe(false);
  });
});

describe("why a press on a GitHub account's own line connected nothing", () => {
  const names = {
    linkedLogin: "main-user",
    signedInLogin: "other-user",
    accountLogin: "acme",
  };
  const accountOnly = {
    linkedLogin: undefined,
    signedInLogin: undefined,
    accountLogin: "acme",
  };

  it.each([
    [
      "github_linked_not_owner",
      "Your linked GitHub account, @main-user, doesn't own acme. An owner can reconnect it, or you can change your linked account in Account settings.",
      "Your linked GitHub account doesn't own acme. An owner can reconnect it, or you can change your linked account in Account settings.",
    ],
    [
      "github_linked_other_account",
      "Your linked GitHub account, @main-user, isn't @acme. @acme can reconnect it, or you can change your linked account in Account settings.",
      "Your linked GitHub account isn't @acme. @acme can reconnect it, or you can change your linked account in Account settings.",
    ],
    [
      "github_linked_no_access",
      "Your linked GitHub account, @main-user, has no access to acme. Get access on GitHub, or change your linked account in Account settings.",
      "Your linked GitHub account has no access to acme. Get access on GitHub, or change your linked account in Account settings.",
    ],
    [
      "github_no_access",
      "@other-user has no access to acme. Get access on GitHub, then press Reconnect again.",
      "This GitHub account has no access to acme. Get access on GitHub, then press Reconnect again.",
    ],
  ])("words %s with and without the names", (code, named, unnamedPerson) => {
    expect(githubAccountRefusalLine(code, names)).toBe(named);
    expect(githubAccountRefusalLine(code, accountOnly)).toBe(unnamedPerson);
    expect(
      githubAccountRefusalLine(code, { ...names, accountLogin: undefined }),
    ).toBeNull();
  });

  it("has no line for another refusal", () => {
    expect(
      githubAccountRefusalLine("github_identity_mismatch", names),
    ).toBeNull();
    expect(githubAccountRefusalLine("github_owner_required", names)).toBeNull();
  });
});

describe("naming the account to connect", () => {
  const startBody = {
    origin: "dashboard",
    selectionVersion: GITHUB_SELECTION_VERSION,
    actionSnapshot: { tools: null, install: null },
  };

  it("takes an optional link id on an install start only", () => {
    const named = { ...startBody, linkId: GITHUB_LINK_ID };
    expect(githubConnectorInstallStartBodySchema.parse(named)).toEqual(named);
    expect(
      githubConnectorInstallStartBodySchema.safeParse({
        ...startBody,
        linkId: "not-a-link",
      }).success,
    ).toBe(false);
    expect(
      githubPersonLinkStartBodySchema.safeParse({
        origin: "dashboard",
        selectionVersion: GITHUB_SELECTION_VERSION,
        linkId: GITHUB_LINK_ID,
      }).success,
    ).toBe(false);
  });

  it("reads an unknown connectsAccount as absent", () => {
    const summary = githubSummary([githubAccount], "connected");
    const connects = {
      ...summary,
      github: { ...summary.github, connectsAccount: true },
    };
    const unknown = {
      ...summary,
      github: { ...summary.github, connectsAccount: "later" },
    };

    expect(environmentConnectorSummarySchema.parse(connects)).toEqual(connects);
    expect(environmentConnectorSummarySchema.safeParse(unknown).success).toBe(
      false,
    );
    expect(
      environmentConnectorsResponseReaderSchema.parse({
        connectors: [connects],
      }),
    ).toEqual({ connectors: [connects] });
    const [read] = environmentConnectorsResponseReaderSchema.parse({
      connectors: [unknown],
    }).connectors;
    expect(read).toHaveProperty("github.accounts", [githubAccount]);
    expect(read).toEqual(summary);
  });
});

describe("sharedJiraNeedsSignIn", () => {
  const shared = (
    status: "connected" | "awaiting_approval" | "disconnected",
    statusReason: string | null,
  ) =>
    environmentConnectorSummarySchema.parse({
      catalogueId: "atlassian",
      tools: null,
      events: {
        status,
        installs: [{ ...slackInstall, provider: "jira", status, statusReason }],
      },
      actionSnapshot: { tools: null, install: installSnapshot },
    });
  const withoutInstall = environmentConnectorSummarySchema.parse({
    catalogueId: "atlassian",
    tools: null,
    events: { status: "disconnected", installs: [] },
    actionSnapshot: noSnapshot,
  });
  const withoutEvents = environmentConnectorSummarySchema.parse({
    catalogueId: "atlassian",
    tools: { status: "disconnected", serverId: null },
    events: null,
    actionSnapshot: noSnapshot,
  });

  it.each([
    ["a lost sign-in", shared("disconnected", "credential_revoked"), true],
    ["an approval still waiting", shared("awaiting_approval", null), true],
    ["an ended connection", shared("disconnected", null), false],
    ["no install", withoutInstall, false],
    ["a working connection", shared("connected", null), false],
    ["no events", withoutEvents, false],
  ])("answers for %s", (_name, connector, needed) => {
    expect(sharedJiraNeedsSignIn(connector)).toBe(needed);
  });
});

describe("the approval a Sentry admin still has to give", () => {
  const approval = {
    url: "https://sentry.io/settings/acme/approve/",
    endsAt: "2026-12-12T08:30:00.000Z",
    yours: true,
  };
  const sentryInstall = {
    ...slackInstall,
    provider: "sentry",
    status: "awaiting_approval",
    statusReason: "sentry_admin_requested",
  } as const;
  const response = (row: object, status: string) => ({
    connectors: [
      {
        ...slackConnector,
        catalogueId: "sentry",
        events: { status, installs: [row] },
      },
    ],
  });
  const readRow = (row: object, status: string) =>
    environmentConnectorsResponseReaderSchema.parse(response(row, status))
      .connectors[0]?.events?.installs[0];

  it.each([
    ["connected", "sentry_approval_ended"],
    ["disconnected", CONNECTOR_ACCESS_ENDED],
    ["awaiting_approval", "sentry_admin_requested"],
  ])("reaches the app on a %s install", (status, statusReason) => {
    const row = { ...sentryInstall, status, statusReason, approval };

    expect(readRow(row, status)).toEqual(row);
  });

  it("may be left out, by the server and by the app", () => {
    const without = response(sentryInstall, "awaiting_approval");
    const withOne = response(
      { ...sentryInstall, approval: { ...approval, url: null, endsAt: null } },
      "awaiting_approval",
    );

    for (const written of [without, withOne]) {
      expect(environmentConnectorsResponseSchema.parse(written)).toEqual(
        written,
      );
      expect(environmentConnectorsResponseReaderSchema.parse(written)).toEqual(
        written,
      );
    }
  });

  it("is served only with an https link", () => {
    const served = (url: string) =>
      environmentConnectorsResponseSchema.safeParse(
        response(
          { ...sentryInstall, approval: { ...approval, url } },
          "awaiting_approval",
        ),
      ).success;

    expect(served(approval.url)).toBe(true);
    expect(served("https://traycer.ai/sentry/approve#tok_abc123")).toBe(true);
    expect(served("http://sentry.io/settings/acme/approve/")).toBe(false);
    expect(served("https://user@traycer.ai/sentry/approve#tok_abc123")).toBe(
      false,
    );
  });

  it("is dropped when the app can't read it, and the install stays", () => {
    expect(
      readRow(
        { ...sentryInstall, approval: { ...approval, later: true } },
        "awaiting_approval",
      ),
    ).toEqual({ ...sentryInstall, approval });
    expect(
      readRow(
        { ...sentryInstall, approval: { ...approval, yours: "later" } },
        "awaiting_approval",
      ),
    ).toStrictEqual({ ...sentryInstall, approval: undefined });
  });

  it.each([
    "sentry_admin_requested",
    "sentry_admin_link_ended",
    "sentry_admin_approved",
  ])("names the waiting reason %s", (statusReason) => {
    expect(sentryWaitingReason({ ...sentryInstall, statusReason })).toBe(
      statusReason,
    );
  });

  it.each([
    ["another service", { provider: "slack" }],
    ["a connected install", { status: "connected" }],
    ["a reason added later", { statusReason: "sentry_admin_later" }],
    ["no reason", { statusReason: null }],
  ])("names no waiting reason for %s", (_label, change) => {
    expect(
      sentryWaitingReason({ ...sentryInstall, ...change }),
    ).toBeUndefined();
  });
});

describe("where a Sentry connection may start", () => {
  const APP = "/sentry-apps/traycer/external-install/";
  const accepted = (url: string) =>
    [
      sentryConnectorInstallStartResponseSchema,
      sentryConnectorInstallStartResponseReaderSchema,
    ].map(
      (schema) =>
        schema.safeParse({ kind: "authorization_required", url }).success,
    );

  it.each([`https://acme.sentry.io${APP}`, `https://sentry.io${APP}`])(
    "opens %s",
    (url) => {
      expect(accepted(url)).toEqual([true, true]);
    },
  );

  it.each([
    "https://acme.sentry.io/settings/account/",
    `https://a.b.sentry.io${APP}`,
    `https://sentry.io.example.com${APP}`,
    `https://evilsentry.io${APP}`,
    `https://-acme.sentry.io${APP}`,
    `https://acme-.sentry.io${APP}`,
    `http://acme.sentry.io${APP}`,
    `https://acme.sentry.io:8443${APP}`,
    `https://user@acme.sentry.io${APP}`,
  ])("refuses %s", (url) => {
    expect(accepted(url)).toEqual([false, false]);
  });
});
