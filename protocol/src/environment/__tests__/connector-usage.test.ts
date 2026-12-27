import { describe, expect, it } from "vitest";
import {
  linearService,
  LINEAR_ADMIN_NEEDED,
  LINEAR_TEAM_REMOVED,
} from "../__fixtures__/linear-service-fixture";
import { connectorUsageResponseSchema } from "../connector-bindings";
import {
  CONNECTOR_ACCESS_ENDED,
  type ConnectorInstallSummary,
  type EnvironmentConnectorSummary,
  type GithubConnectorAccount,
} from "../connector-installs";
import {
  connectorUnnamedBots,
  connectorUsageBots,
  teamsUsage,
  webhookUsageBots,
} from "../connector-usage";
import {
  githubGroups,
  githubLines,
  githubNameOnly,
  githubUsageLoss,
} from "../connector-github-usage";
import { GITHUB_SELECTION_VERSION, githubAccount } from "./github-fixtures";

const ENVIRONMENT_ID = "env_01J0000000000000000000000A";
const INSTALL_KEY = "slack-install";
const OWNERSHIP_GENERATION = "00000000-0000-4000-8000-000000000001";
const BOT = {
  taskId: "task-a",
  botOwnerKey: "owner-a",
  botChatId: "chat-a",
  title: "Build bot",
};

function service(
  catalogueId: string,
  status: "connected" | "disconnected",
): EnvironmentConnectorSummary {
  const install =
    status === "connected"
      ? {
          id: INSTALL_KEY,
          environmentId: ENVIRONMENT_ID,
          provider: catalogueId,
          vendorAccountId: null,
          vendorAccountLabel: null,
          botAddress: null,
          status,
          statusReason: null,
        }
      : null;
  return {
    catalogueId,
    tools: null,
    events:
      catalogueId === "github"
        ? { kind: "managed_elsewhere", status, installs: [] }
        : {
            status,
            installs: install === null ? [] : [install],
          },
    actionSnapshot: {
      tools: null,
      install:
        install === null || catalogueId === "github"
          ? null
          : {
              installKey: INSTALL_KEY,
              ownershipGeneration: OWNERSHIP_GENERATION,
              credentialRevision: 1,
            },
    },
  };
}

/** A Sentry service whose one install is in this state. */
function sentryService(
  status: ConnectorInstallSummary["status"],
  statusReason: string | null,
): EnvironmentConnectorSummary {
  return {
    catalogueId: "sentry",
    tools: null,
    events: {
      status,
      installs: [
        {
          id: INSTALL_KEY,
          environmentId: ENVIRONMENT_ID,
          provider: "sentry",
          vendorAccountId: null,
          vendorAccountLabel: null,
          botAddress: null,
          status,
          statusReason,
        },
      ],
    },
    actionSnapshot: {
      tools: null,
      install: {
        installKey: INSTALL_KEY,
        ownershipGeneration: OWNERSHIP_GENERATION,
        credentialRevision: 1,
      },
    },
  };
}

function usage(installs: unknown) {
  return connectorUsageResponseSchema.parse({
    environmentId: ENVIRONMENT_ID,
    installs,
  });
}

function githubService(
  accounts: readonly GithubConnectorAccount[],
): EnvironmentConnectorSummary {
  return {
    catalogueId: "github",
    tools: null,
    events: { kind: "github_accounts", status: "connected", installs: [] },
    actionSnapshot: { tools: null, install: null },
    github: {
      selectionVersion: GITHUB_SELECTION_VERSION,
      personLinked: true,
      accounts: [...accounts],
    },
  };
}

describe("connector usage projection", () => {
  it("names bots after removal in Linear only for the same ownership generation", () => {
    const report = {
      environmentId: ENVIRONMENT_ID,
      tools: { serverId: "tools", updatedAt: new Date(0).toISOString() },
      install: {
        installKey: INSTALL_KEY,
        ownershipGeneration: OWNERSHIP_GENERATION,
        credentialRevision: 1,
      },
    };
    const revoked = linearService(report, LINEAR_TEAM_REMOVED);
    const waiting = linearService(report, LINEAR_ADMIN_NEEDED);
    const row = {
      provider: "linear",
      installKey: INSTALL_KEY,
      complete: true,
      total: 1,
      bots: [BOT],
    };
    expect(
      connectorUsageBots(
        revoked,
        usage([{ ...row, ownershipGeneration: OWNERSHIP_GENERATION }]),
      ),
    ).toEqual([BOT]);
    expect(
      connectorUsageBots(
        revoked,
        usage([{ ...row, ownershipGeneration: "another" }]),
      ),
    ).toBeNull();
    for (const ownershipGeneration of ["another", OWNERSHIP_GENERATION])
      expect(
        connectorUsageBots(waiting, usage([{ ...row, ownershipGeneration }])),
      ).toBeNull();
    expect(connectorUsageBots(revoked, usage([row]))).toBeNull();
  });

  it("deduplicates full bot keys from the current direct install", () => {
    const answer = usage([
      {
        provider: "slack",
        installKey: INSTALL_KEY,
        ownershipGeneration: OWNERSHIP_GENERATION,
        complete: true,
        total: 2,
        bots: [BOT, BOT],
      },
      {
        provider: "slack",
        installKey: "old-install",
        complete: true,
        total: 0,
        bots: [],
      },
    ]);

    expect(connectorUsageBots(service("slack", "connected"), answer)).toEqual([
      BOT,
    ]);
  });

  it("keeps a bot's chosen picture, and lists a bot whose picture it cannot read without one", () => {
    const chosen = {
      ...BOT,
      botChatId: "chat-b",
      appearance: {
        mark: { kind: "mascot", shape: "cat" },
        color: "#e5484d",
      },
    };
    const rows = (appearance: unknown) => [
      {
        provider: "slack",
        installKey: INSTALL_KEY,
        ownershipGeneration: OWNERSHIP_GENERATION,
        complete: true,
        total: 2,
        bots: [{ ...chosen, appearance }, BOT],
      },
    ];

    expect(
      connectorUsageBots(
        service("slack", "connected"),
        usage(rows(chosen.appearance)),
      ),
    ).toEqual([chosen, BOT]);
    const { appearance: _unread, ...unpictured } = chosen;
    const unreadable = usage(
      rows({ mark: { kind: "photo", shape: "cat" }, color: null }),
    );
    expect(unreadable.installs[0]?.total).toBe(2);
    expect(
      connectorUsageBots(service("slack", "connected"), unreadable),
    ).toEqual([unpictured, BOT]);
  });

  it("keeps usage unknown for an incomplete current install", () => {
    const answer = usage([
      {
        provider: "slack",
        installKey: INSTALL_KEY,
        complete: false,
        ownershipGeneration: OWNERSHIP_GENERATION,
        total: null,
        bots: [],
      },
    ]);

    expect(
      connectorUsageBots(service("slack", "connected"), answer),
    ).toBeNull();
  });

  it.each([
    ["a missing generation", undefined],
    ["a reused install id", "00000000-0000-4000-8000-000000000002"],
  ])(
    "keeps a direct install unknown with %s",
    (_label, ownershipGeneration) => {
      const answer = usage([
        {
          provider: "discord",
          installKey: INSTALL_KEY,
          ...(ownershipGeneration === undefined ? {} : { ownershipGeneration }),
          complete: true,
          total: 1,
          bots: [BOT],
        },
      ]);

      expect(
        connectorUsageBots(service("discord", "connected"), answer),
      ).toBeNull();
    },
  );

  it("matches a direct Discord usage row to its install generation", () => {
    const answer = usage([
      {
        provider: "discord",
        installKey: INSTALL_KEY,
        ownershipGeneration: OWNERSHIP_GENERATION,
        complete: true,
        total: 1,
        bots: [BOT],
      },
    ]);

    expect(connectorUsageBots(service("discord", "connected"), answer)).toEqual(
      [BOT],
    );
  });

  it("deduplicates GitHub bots across accounts and withholds any incomplete aggregate", () => {
    const rows = [
      {
        provider: "github",
        installKey: "gh-a",
        complete: true,
        total: 1,
        bots: [BOT],
      },
      {
        provider: "github",
        installKey: "gh-b",
        complete: true,
        total: 1,
        bots: [BOT],
      },
    ];
    const complete = usage(rows);
    const incomplete = usage([
      rows[0],
      {
        provider: "github",
        installKey: "gh-b",
        complete: false,
        total: null,
        bots: [],
      },
    ]);

    expect(
      connectorUsageBots(service("github", "connected"), complete),
    ).toEqual([BOT]);
    expect(
      connectorUsageBots(
        service("github", "connected"),
        usage([...rows].reverse()),
      ),
    ).toEqual([BOT]);
    expect(
      connectorUsageBots(service("github", "connected"), incomplete),
    ).toBeNull();
  });

  it("keeps one GitHub row with every name and trigger when another account only knows its name", () => {
    const mention = { name: "QA Web", repositories: [] };
    const rule = {
      bindingId: "a",
      repository: "acme/web",
      events: ["New issues"],
      paused: true,
    };
    const named = { ...BOT, github: { mentions: [mention], triggers: [] } };
    const configured = {
      ...BOT,
      github: {
        mentions: [{ ...mention, name: "Other" }],
        triggers: [rule],
      },
    };
    const first = {
      provider: "github",
      installKey: "a",
      complete: true,
      total: 1,
      bots: [configured],
      githubNamedBots: [],
    };
    const second = {
      ...first,
      installKey: "b",
      total: 0,
      bots: [],
      githubNamedBots: [named],
    };
    const answer = usage([first, second, { ...second, installKey: "c" }]);
    const bots = connectorUsageBots(service("github", "connected"), answer);
    expect(bots).toHaveLength(1);
    expect(bots?.[0]?.github).toEqual({
      mentions: [{ ...mention, name: "Other" }, mention],
      triggers: [rule],
    });
    expect(githubNameOnly(bots?.[0] ?? BOT)).toBe(false);
  });

  it("keeps a 1,001 name-only bot directory searchable after folding", () => {
    const namedBots = Array.from({ length: 1_001 }, (_, index) => ({
      ...BOT,
      botChatId: `chat-${index}`,
      title: `Helper ${index}`,
      github: {
        mentions: [{ name: `Alias ${index}`, repositories: [] }],
        triggers: [],
      },
    }));
    const projected = connectorUsageBots(
      service("github", "connected"),
      usage([
        {
          provider: "github",
          installKey: "account-a",
          complete: true,
          total: 0,
          bots: [],
          githubNamedBots: namedBots,
        },
      ]),
    );

    if (projected === null) throw new Error("Expected a complete GitHub list");
    const grouped = githubGroups(projected, "alias 1000");

    expect(grouped.configured).toEqual([]);
    expect(grouped.fold).toBe("1001 more bots answer when named");
    expect(grouped.named).toHaveLength(1);
    expect(grouped.named[0]?.title).toBe("Helper 1000");
  });

  it("keeps a bot with unread rules configured when another account only knows its name", () => {
    const unread = {
      ...BOT,
      github: {
        mentions: [{ name: "QA Web", repositories: [] }],
        triggers: null,
      },
    };
    const nameOnly = {
      ...BOT,
      github: {
        mentions: [{ name: "QA Web", repositories: [] }],
        triggers: [],
      },
    };
    const answer = usage([
      {
        provider: "github",
        installKey: "account-a",
        complete: true,
        total: 1,
        bots: [unread],
        githubNamedBots: [],
      },
      {
        provider: "github",
        installKey: "account-b",
        complete: true,
        total: 0,
        bots: [],
        githubNamedBots: [nameOnly],
      },
    ]);
    const projected = connectorUsageBots(
      service("github", "connected"),
      answer,
    );

    if (projected === null) throw new Error("Expected a complete GitHub list");
    expect(projected).toHaveLength(1);
    expect(githubNameOnly(projected[0] ?? BOT)).toBe(false);
    expect(githubGroups(projected, "").configured).toHaveLength(1);
  });

  it("describes the exact GitHub account disconnect and only its running alerts", () => {
    const accountUsage = usage([
      {
        provider: "github",
        installKey: "account-a",
        complete: true,
        total: 1,
        bots: [
          {
            ...BOT,
            github: {
              mentions: [{ name: "QA Web", repositories: ["acme/web"] }],
              triggers: [
                {
                  bindingId: "running",
                  repository: "acme/api",
                  events: ["New issues"],
                  paused: false,
                },
                {
                  bindingId: "paused",
                  repository: "acme/private",
                  events: ["New issues"],
                  paused: true,
                },
                {
                  bindingId: "abbreviation",
                  repository: null,
                  events: ["New CI failures"],
                  paused: false,
                },
              ],
            },
          },
        ],
        githubNamedBots: [
          {
            ...BOT,
            botChatId: "chat-name-only",
            title: "Named bot",
            github: {
              mentions: [{ name: "QA Named", repositories: [] }],
              triggers: [],
            },
          },
        ],
      },
      {
        provider: "github",
        installKey: "account-b",
        complete: true,
        total: 0,
        bots: [],
        githubNamedBots: [],
      },
    ]);

    expect(
      githubUsageLoss(accountUsage, {
        status: "connected",
        installKey: "account-a",
        accountLogin: "acme",
      }),
    ).toEqual({
      sentence: "2 bots stop answering in acme.",
      alerts: [
        "Build bot: new issues in acme/api and new CI failures in all repositories",
      ],
    });
  });

  it("uses the general disconnect sentence when GitHub usage is incomplete", () => {
    const answer = usage([
      {
        provider: "github",
        installKey: "account-a",
        complete: true,
        total: 1,
        bots: [BOT],
        githubNamedBots: null,
      },
    ]);

    expect(
      githubUsageLoss(answer, {
        status: "connected",
        installKey: "account-a",
        accountLogin: "acme",
      }),
    ).toBeNull();
  });

  it("keeps GitHub event abbreviations intact in row labels", () => {
    expect(
      githubLines(
        {
          mentions: [],
          triggers: [
            {
              bindingId: "ci",
              repository: "acme/web",
              events: ["New CI failures"],
              paused: false,
            },
          ],
        },
        true,
      ).triggers,
    ).toEqual([{ bindingId: "ci", line: "acme/web · New CI failures" }]);
  });

  it.each([
    ["acme then beta", false],
    ["beta then acme", true],
  ])(
    "keeps GitHub names and trigger owners when the accounts arrive %s",
    (_label, reverse) => {
      const acmeInstall = "account-acme";
      const betaInstall = "account-beta";
      const acmeBot = {
        ...BOT,
        github: {
          mentions: [{ name: "Alpha", repositories: [] }],
          triggers: [
            {
              bindingId: "acme-all",
              repository: null,
              events: ["New issues"],
              paused: false,
            },
          ],
        },
      };
      const betaBot = {
        ...BOT,
        github: {
          mentions: [{ name: "Beta", repositories: [] }],
          triggers: [],
        },
      };
      const rows = [
        {
          provider: "github",
          installKey: acmeInstall,
          complete: true,
          total: 1,
          bots: [acmeBot],
          githubNamedBots: [],
        },
        {
          provider: "github",
          installKey: betaInstall,
          complete: true,
          total: 1,
          bots: [betaBot],
          githubNamedBots: [],
        },
      ];
      const accounts = [
        { ...githubAccount, installKey: acmeInstall, accountLogin: "acme" },
        { ...githubAccount, installKey: betaInstall, accountLogin: "beta" },
      ];
      const projected = connectorUsageBots(
        githubService(accounts),
        usage(reverse ? [...rows].reverse() : rows),
      );

      if (projected === null) throw new Error("Expected complete GitHub usage");
      expect(projected).toHaveLength(1);
      const github = projected[0]?.github;
      if (!github) throw new Error("Expected GitHub bot details");
      expect(githubLines(github, true)).toEqual({
        addresses: expect.arrayContaining([
          {
            address: "@traycerai Alpha",
            line: "@traycerai Alpha · only in acme",
          },
          {
            address: "@traycerai Beta",
            line: "@traycerai Beta · only in beta",
          },
        ]),
        triggers: [{ bindingId: "acme-all", line: "All in acme · New issues" }],
      });
    },
  );

  it("shows the repository label when a GitHub name is unknown to one owner", () => {
    expect(
      githubLines(
        {
          mentions: [{ name: null, repositories: ["acme/web"] }],
          triggers: [],
        },
        false,
      ).addresses,
    ).toEqual([{ address: null, line: "only in web" }]);
  });

  it("keeps disconnected and unread usage unknown", () => {
    const answer = usage([]);

    expect(
      connectorUsageBots(service("slack", "disconnected"), answer),
    ).toBeNull();
    expect(
      connectorUsageBots(service("slack", "connected"), undefined),
    ).toBeNull();
  });

  const other = { ...BOT, botChatId: "chat-b", title: "Other bot" };
  const sharedRow = (installKey: string, bots: (typeof BOT)[]) => ({
    provider: "teams",
    installKey,
    ownershipGeneration: OWNERSHIP_GENERATION,
    complete: true,
    total: bots.length,
    bots,
  });

  it.each([
    [
      "gives each bot of the own apps and a shared app once",
      { complete: true, total: 1, bots: [BOT] },
      [BOT, other],
    ],
    [
      "stays unknown while the own apps' row is incomplete",
      { complete: false, total: null, bots: [] },
      null,
    ],
  ])(
    "for Teams under an install no row names, %s",
    (_label, ownApps, expected) => {
      const answer = usage([
        { provider: "teams", installKey: "own-apps", ...ownApps },
        sharedRow("shared-install", [BOT, other]),
      ]);

      expect(connectorUsageBots(service("teams", "connected"), answer)).toEqual(
        expected,
      );
    },
  );

  it("gives a shared Teams app only its current install's bots where no bot has its own app", () => {
    const answer = usage([
      sharedRow(INSTALL_KEY, [BOT]),
      sharedRow("old-install", [other]),
    ]);

    expect(connectorUsageBots(service("teams", "connected"), answer)).toEqual([
      BOT,
    ]);
  });

  const sentryRow = (ownershipGeneration: string) => ({
    provider: "sentry",
    installKey: INSTALL_KEY,
    ownershipGeneration,
    complete: true,
    total: 1,
    bots: [BOT],
  });

  it.each([
    ["waiting", "awaiting_approval", "sentry_admin_requested"],
    ["lost", "disconnected", CONNECTOR_ACCESS_ENDED],
  ] as const)(
    "keeps the bots of a %s install, whatever generation the answer names",
    (_label, status, statusReason) => {
      for (const generation of [
        OWNERSHIP_GENERATION,
        "00000000-0000-4000-8000-000000000002",
      ]) {
        expect(
          connectorUsageBots(
            sentryService(status, statusReason),
            usage([sentryRow(generation)]),
          ),
        ).toEqual([BOT]);
      }
      expect(
        connectorUsageBots(sentryService(status, statusReason), usage([])),
      ).toBeNull();
    },
  );

  it("tells a lost connection from one disconnected by hand", () => {
    const answer = usage([sentryRow(OWNERSHIP_GENERATION)]);

    expect(
      connectorUsageBots(
        sentryService("disconnected", CONNECTOR_ACCESS_ENDED),
        answer,
      ),
    ).toEqual([BOT]);
    expect(
      connectorUsageBots(sentryService("disconnected", null), answer),
    ).toBeNull();
  });

  it("treats an empty complete current install as zero bots", () => {
    const answer = usage([
      {
        provider: "slack",
        installKey: INSTALL_KEY,
        ownershipGeneration: OWNERSHIP_GENERATION,
        complete: true,
        total: 0,
        bots: [],
      },
    ]);

    expect(connectorUsageBots(service("slack", "connected"), answer)).toEqual(
      [],
    );
  });

  it("accepts optional more on complete rows without counting it in total, and rejects more on incomplete rows", () => {
    const completeRow = {
      provider: "teams",
      installKey: "own-apps",
      complete: true,
      bots: [BOT],
      total: 1,
      more: 3,
    };
    expect(usage([completeRow]).installs).toEqual([completeRow]);
    expect(
      connectorUsageResponseSchema.safeParse({
        environmentId: ENVIRONMENT_ID,
        installs: [{ ...completeRow, total: 4 }],
      }).success,
    ).toBe(false);

    const incompleteRow = {
      provider: "teams",
      installKey: "own-apps",
      complete: false,
      bots: [],
      total: null,
    };
    expect(usage([incompleteRow]).installs).toEqual([incompleteRow]);
    expect(
      connectorUsageResponseSchema.safeParse({
        environmentId: ENVIRONMENT_ID,
        installs: [{ ...incompleteRow, more: 1 }],
      }).success,
    ).toBe(false);

    expect(teamsUsage(usage([completeRow]))).toEqual({
      bots: [BOT],
      more: 3,
      unnamed: 0,
    });
    expect(
      teamsUsage(
        usage([
          {
            provider: "teams",
            installKey: "own-apps",
            complete: true,
            bots: [BOT],
            total: 1,
          },
        ]),
      ),
    ).toEqual({ bots: [BOT], more: null, unnamed: 0 });
  });
});

describe("bots that no row names", () => {
  const answer = (provider: string, installKey: string) =>
    connectorUsageResponseSchema.parse({
      environmentId: ENVIRONMENT_ID,
      installs: [
        {
          provider,
          installKey,
          complete: true,
          bots: [BOT],
          total: 1,
          moreBots: true,
          ...(provider === "teams" && { more: 2 }),
        },
      ],
      unnamedBots: { [provider]: 43 },
    });

  it("are counted for their service alone", () => {
    const usage = answer("linear", INSTALL_KEY);
    expect(connectorUnnamedBots(service("linear", "connected"), usage)).toBe(
      43,
    );
    expect(connectorUnnamedBots(service("slack", "connected"), usage)).toBe(0);
  });

  it("add to the bots that Teams counts because this person can't see them", () => {
    expect(teamsUsage(answer("teams", "own-apps"))).toEqual({
      bots: [BOT],
      more: 45,
      unnamed: 43,
    });
  });
});

describe("webhook usage", () => {
  function answerWith(webhooks: unknown) {
    return { environmentId: ENVIRONMENT_ID, installs: [], webhooks };
  }

  it("gives the bots of a complete read", () => {
    const answer = connectorUsageResponseSchema.parse(
      answerWith({ complete: true, total: 1, bots: [BOT] }),
    );

    expect(webhookUsageBots(answer)).toEqual([BOT]);
  });

  it("gives no bots for an incomplete read", () => {
    const answer = connectorUsageResponseSchema.parse(
      answerWith({ complete: false, total: null, bots: [] }),
    );

    expect(webhookUsageBots(answer)).toBeNull();
  });

  it("reads an answer that says nothing about webhooks as unknown", () => {
    expect(webhookUsageBots(usage([]))).toBeNull();
  });

  it("refuses a complete read whose total is not its number of bots", () => {
    expect(
      connectorUsageResponseSchema.safeParse(
        answerWith({ complete: true, total: 2, bots: [BOT] }),
      ).success,
    ).toBe(false);
  });
});
