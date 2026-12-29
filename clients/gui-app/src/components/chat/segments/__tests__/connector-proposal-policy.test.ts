import { describe, expect, it } from "vitest";
import {
  environmentConnectorSummarySchema,
  SENTRY_APPROVAL_ENDED,
  type EnvironmentConnectorSummary,
  type SentryWaitingReason,
} from "@traycer/protocol/environment/connector-installs";
import {
  connectedGithubAccount,
  proposalCardView,
  type ProposalCardView,
  type ProposalEnvironmentRead,
  type ProposalServicesRead,
} from "@/components/chat/segments/connector-proposal-policy";
import {
  githubAccount,
  githubRow,
  releasedGithubRow,
  SELECTED_TOOLS_SERVER_ID,
} from "@/components/settings/environment/__tests__/environment-connectors-support";

const ENVIRONMENT: ProposalEnvironmentRead = {
  kind: "environment",
  environmentId: "env-1",
};

type PartStatus = "connected" | "awaiting_approval" | "disconnected";
type ToolsStatus = "connected" | "disconnected";

/** A summary as the services read accepts it; a null part is not offered. */
function row(
  catalogueId: string,
  toolsStatus: ToolsStatus | null,
  eventsStatus: PartStatus | null,
): EnvironmentConnectorSummary {
  const tools =
    toolsStatus === null
      ? null
      : { status: toolsStatus, serverId: SELECTED_TOOLS_SERVER_ID };
  const installKey = "77777777-7777-4777-8777-777777777777";
  const installs =
    eventsStatus === null || eventsStatus === "disconnected"
      ? []
      : [
          {
            id: installKey,
            environmentId: "env-1",
            provider: catalogueId,
            vendorAccountId: null,
            vendorAccountLabel: null,
            botAddress: null,
            status: eventsStatus,
            statusReason: null,
          },
        ];
  return environmentConnectorSummarySchema.parse({
    catalogueId,
    tools,
    events: eventsStatus === null ? null : { status: eventsStatus, installs },
    actionSnapshot: {
      tools:
        tools === null
          ? null
          : {
              serverId: tools.serverId,
              updatedAt: "2026-12-12T08:30:00.000Z",
            },
      install:
        installs.length === 0
          ? null
          : {
              installKey,
              ownershipGeneration: "88888888-8888-4888-8888-888888888888",
              credentialRevision: 1,
            },
    },
  });
}

const LOST_JIRA = {
  id: "77777777-7777-4777-8777-777777777777",
  environmentId: "env-1",
  provider: "jira",
  vendorAccountId: "site-1",
  vendorAccountLabel: "Acme",
  botAddress: null,
  status: "disconnected",
  statusReason: "credential_revoked",
};

/** Sentry at Acme, as the list reports it while its admin has a say. */
function sentryAt(
  status: "awaiting_approval" | "connected",
  statusReason: SentryWaitingReason | typeof SENTRY_APPROVAL_ENDED,
  tools: ToolsStatus | null,
): EnvironmentConnectorSummary {
  const installKey = "77777777-7777-4777-8777-777777777777";
  return environmentConnectorSummarySchema.parse({
    catalogueId: "sentry",
    tools:
      tools === null
        ? null
        : { status: tools, serverId: SELECTED_TOOLS_SERVER_ID },
    events: {
      status,
      installs: [
        {
          id: installKey,
          environmentId: "env-1",
          provider: "sentry",
          vendorAccountId: "org-acme",
          vendorAccountLabel: "Acme",
          botAddress: null,
          status,
          statusReason,
        },
      ],
    },
    actionSnapshot: {
      tools:
        tools === null
          ? null
          : {
              serverId: SELECTED_TOOLS_SERVER_ID,
              updatedAt: "2026-12-12T08:30:00.000Z",
            },
      install: {
        installKey,
        ownershipGeneration: "88888888-8888-4888-8888-888888888888",
        credentialRevision: 1,
      },
    },
  });
}

function success(
  connectors: readonly EnvironmentConnectorSummary[],
): ProposalServicesRead {
  return { kind: "success", connectors, readAt: Date.now() };
}

function view(input: {
  readonly catalogueId?: string;
  readonly purpose?: "notes";
  readonly dismissed?: boolean;
  readonly githubOwner?: string | null;
  readonly environment?: ProposalEnvironmentRead;
  readonly services?: ProposalServicesRead;
  readonly connectReady?: boolean;
}): ProposalCardView {
  return proposalCardView({
    catalogueId: input.catalogueId ?? "slack",
    purpose: input.purpose,
    dismissed: input.dismissed ?? false,
    githubOwner: input.githubOwner ?? null,
    environment: input.environment ?? ENVIRONMENT,
    services: input.services ?? success([]),
    connectReady: input.connectReady ?? true,
  });
}

describe("proposalCardView", () => {
  it.each([
    ["connected", "a bot is in Jira by itself", 1, []],
    ["connect", "no bot is", 0, []],
    ["connect", "the shared connection lost its sign-in", 1, [LOST_JIRA]],
  ] as const)(
    "with Jira's tools connected alone says %s when %s",
    (kind, _when, count, installs) => {
      const entry = environmentConnectorSummarySchema.parse({
        ...row(
          "atlassian",
          "connected",
          installs.length === 0 ? null : "connected",
        ),
        events: { status: "disconnected", installs },
        jiraBots: { count, siteUrls: [] },
      });

      expect(
        view({ catalogueId: "atlassian", services: success([entry]) }),
      ).toMatchObject({
        kind,
        ...(kind === "connect" ? { reconnect: true } : {}),
      });
    },
  );

  it("hides an unknown catalogue id", () => {
    expect(
      view({
        catalogueId: "not-in-catalogue",
        services: success([row("not-in-catalogue", "connected", "connected")]),
      }),
    ).toEqual({ kind: "hidden" });
  });

  it("hides a dismissed proposal even when the list would say connected", () => {
    expect(
      view({
        dismissed: true,
        services: success([row("slack", "connected", "connected")]),
      }),
    ).toEqual({ kind: "hidden" });
  });

  it("stays dismiss-only while the environment is pending or unavailable", () => {
    const connected = success([row("slack", "connected", "connected")]);
    const connectable = success([row("slack", "disconnected", null)]);

    expect(
      view({ environment: { kind: "pending" }, services: connected }),
    ).toEqual({ kind: "dismiss-only", name: "Slack" });
    expect(
      view({ environment: { kind: "pending" }, services: connectable }),
    ).toEqual({ kind: "dismiss-only", name: "Slack" });
    expect(
      view({ environment: { kind: "unavailable" }, services: connected }),
    ).toEqual({ kind: "dismiss-only", name: "Slack" });
    expect(
      view({ environment: { kind: "unavailable" }, services: connectable }),
    ).toEqual({ kind: "dismiss-only", name: "Slack" });
  });

  it("stays dismiss-only while services are idle, pending, or closed", () => {
    expect(view({ services: { kind: "idle" } })).toEqual({
      kind: "dismiss-only",
      name: "Slack",
    });
    expect(view({ services: { kind: "pending" } })).toEqual({
      kind: "dismiss-only",
      name: "Slack",
    });
    expect(view({ services: { kind: "closed" } })).toEqual({
      kind: "dismiss-only",
      name: "Slack",
    });
  });

  it("hides a success list that omits the catalogue id", () => {
    expect(
      view({
        services: success([row("sentry", "connected", "connected")]),
      }),
    ).toEqual({ kind: "hidden" });
    expect(view({ services: success([]) })).toEqual({ kind: "hidden" });
  });

  it("hides an entry whose tools and events are both null", () => {
    // The schema refuses this entry; the type still allows it.
    const empty: EnvironmentConnectorSummary = {
      catalogueId: "slack",
      tools: null,
      events: null,
      actionSnapshot: { tools: null, install: null },
    };

    expect(view({ services: success([empty]) })).toEqual({
      kind: "hidden",
    });
  });

  it("shows connected when every offered part is connected", () => {
    expect(
      view({ services: success([row("slack", "connected", null)]) }),
    ).toEqual({ kind: "connected", name: "Slack" });
    expect(
      view({ services: success([row("slack", null, "connected")]) }),
    ).toEqual({ kind: "connected", name: "Slack" });
    expect(
      view({
        services: success([row("slack", "connected", "connected")]),
      }),
    ).toEqual({ kind: "connected", name: "Slack" });
  });

  it.each([
    ["no tools and no bot", "disconnected", "disconnected"],
    ["only tools offered", "disconnected", null],
    ["only a bot offered", null, "disconnected"],
  ] as const)(
    "offers Connect, not Reconnect, when nothing is connected: %s",
    (_state, tools, events) => {
      for (const connectReady of [true, false]) {
        expect(
          view({
            connectReady,
            services: success([row("slack", tools, events)]),
          }),
        ).toEqual({
          kind: "connect",
          name: "Slack",
          connectEnabled: connectReady,
          reconnect: false,
          forNotes: false,
          approval: null,
        });
      }
    },
  );

  it.each([
    ["Slack with its tools and no bot", "slack", "connected", "disconnected"],
    ["Slack with its bot and no tools", "slack", "disconnected", "connected"],
    ["a waiting Teams", "teams", null, "awaiting_approval"],
    [
      "Sentry waiting for its approval",
      "sentry",
      "disconnected",
      "awaiting_approval",
    ],
    ["an approved Sentry with no tools", "sentry", "disconnected", "connected"],
  ] as const)(
    "offers Reconnect for %s",
    (_state, catalogueId, tools, events) => {
      for (const connectReady of [true, false]) {
        expect(
          view({
            catalogueId,
            connectReady,
            services: success([row(catalogueId, tools, events)]),
          }),
        ).toMatchObject({
          kind: "connect",
          connectEnabled: connectReady,
          reconnect: true,
          forNotes: false,
        });
      }
    },
  );

  it("uses the catalogue name", () => {
    expect(
      view({
        catalogueId: "slack",
        services: success([row("slack", "connected", null)]),
      }),
    ).toEqual({ kind: "connected", name: "Slack" });
    expect(
      view({
        catalogueId: "linear",
        services: success([row("linear", "connected", null)]),
      }),
    ).toEqual({ kind: "connected", name: "Linear" });
  });

  describe("GitHub", () => {
    it("is dismiss-only on the released shape, whatever its tools and events say", () => {
      const released = releasedGithubRow();
      const managed = ["connected", "disconnected"] as const;
      const events = [
        null,
        ...managed.map((status) => ({ ...released.events, status })),
      ];
      for (const part of events) {
        for (const status of managed) {
          const entry = environmentConnectorSummarySchema.parse({
            ...released,
            tools: { ...released.tools, status },
            events: part,
          });
          expect(
            view({ catalogueId: "github", services: success([entry]) }),
          ).toEqual({ kind: "dismiss-only", name: "GitHub" });
        }
      }
    });

    it("shows connected from an aggregate connected native row", () => {
      expect(
        view({
          catalogueId: "github",
          services: success([githubRow([githubAccount(1, {})], true)]),
        }),
      ).toEqual({ kind: "connected", name: "GitHub" });
    });

    it("matches a repository's connected GitHub account regardless of case, and keeps Connect when only another account is connected", () => {
      const acme = githubAccount(1, { accountLogin: "AcMe" });
      const other = githubAccount(2, { accountLogin: "octo-other" });
      const disconnected = githubAccount(3, {
        accountLogin: "acme",
        status: "disconnected",
      });

      expect(
        connectedGithubAccount(githubRow([other, acme], true), "aCmE"),
      ).toEqual(acme);
      expect(
        view({
          catalogueId: "github",
          githubOwner: "aCmE",
          services: success([githubRow([other, acme], true)]),
        }),
      ).toEqual({ kind: "connected", name: "GitHub" });

      expect(
        connectedGithubAccount(githubRow([other, disconnected], true), "acme"),
      ).toBeNull();
      expect(
        view({
          catalogueId: "github",
          githubOwner: "acme",
          services: success([githubRow([other, disconnected], true)]),
        }),
      ).toEqual({
        kind: "connect",
        name: "GitHub",
        connectEnabled: true,
        reconnect: false,
        forNotes: false,
        approval: null,
      });
    });

    it.each([
      ["no account", []],
      [
        "an account that is off",
        [githubAccount(1, { status: "disconnected" })],
      ],
      [
        "a request that waits",
        [
          githubAccount(1, {
            status: "awaiting_approval",
            statusReason: "github_install_requested",
          }),
        ],
      ],
    ])(
      "offers Connect, not Reconnect, from a native row with %s",
      (_state, accounts) => {
        for (const connectReady of [true, false]) {
          expect(
            view({
              catalogueId: "github",
              connectReady,
              services: success([githubRow(accounts, true)]),
            }),
          ).toEqual({
            kind: "connect",
            name: "GitHub",
            connectEnabled: connectReady,
            reconnect: false,
            forNotes: false,
            approval: null,
          });
        }
      },
    );
  });
  describe("Sentry's own admin", () => {
    it.each([
      ["asked for", "sentry_admin_requested", "requested"],
      ["past its link's end", "sentry_admin_link_ended", "link-ended"],
      ["approved", "sentry_admin_approved", "approved"],
    ] as const)(
      "waits for an admin once it is %s, and is not a Reconnect",
      (_state, statusReason, phase) => {
        // Its tools are signed in, so the service reads as partly connected.
        for (const tools of ["connected", "disconnected"] as const) {
          expect(
            view({
              catalogueId: "sentry",
              services: success([
                sentryAt("awaiting_approval", statusReason, tools),
              ]),
            }),
          ).toMatchObject({
            kind: "connect",
            name: "Sentry",
            reconnect: false,
            forNotes: false,
            approval: { phase, place: "Acme" },
          });
        }
      },
    );

    it("offers Reconnect, and no wait, once its approval ended on a connected service", () => {
      expect(
        view({
          catalogueId: "sentry",
          services: success([
            sentryAt("connected", SENTRY_APPROVAL_ENDED, null),
          ]),
        }),
      ).toMatchObject({
        kind: "connect",
        name: "Sentry",
        reconnect: true,
        forNotes: false,
        approval: null,
      });
    });
  });

  describe("a proposal to add notes", () => {
    /** A connected PagerDuty whose connection says `addsNotes`, or nothing. */
    function pagerDuty(
      addsNotes: boolean | undefined,
    ): EnvironmentConnectorSummary {
      const entry = row("pagerduty", null, "connected");
      return environmentConnectorSummarySchema.parse({
        ...entry,
        events: {
          status: "connected",
          installs: entry.events?.installs.map((install) => ({
            ...install,
            ...(addsNotes === undefined ? {} : { addsNotes }),
          })),
        },
      });
    }

    it("offers to connect a connected service again that may not add them", () => {
      expect(
        view({
          catalogueId: "pagerduty",
          purpose: "notes",
          services: success([pagerDuty(false)]),
        }),
      ).toEqual({
        kind: "connect",
        name: "PagerDuty",
        connectEnabled: true,
        reconnect: false,
        forNotes: true,
        approval: null,
      });
    });

    it.each([
      ["may add notes", true],
      ["doesn't say whether it may, as from an older server", undefined],
    ])("is connected once the connection %s", (_label, addsNotes) => {
      expect(
        view({
          catalogueId: "pagerduty",
          purpose: "notes",
          services: success([pagerDuty(addsNotes)]),
        }),
      ).toEqual({ kind: "connected", name: "PagerDuty" });
    });

    it("is an ordinary Connect while nothing is connected", () => {
      expect(
        view({
          catalogueId: "pagerduty",
          purpose: "notes",
          services: success([row("pagerduty", null, "disconnected")]),
        }),
      ).toMatchObject({ kind: "connect", forNotes: false });
    });
  });
});
