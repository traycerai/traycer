import { describe, expect, it } from "vitest";
import type { TaskMoveBindingImpact } from "@traycer/protocol/host/epic/task-move-cloud";
import type { ConfigurationConnectorServer } from "@traycer-clients/shared/environment/configuration-settings";
import {
  buildPostMoveSetup,
  buildPreMoveSetup,
  captureMoveSetupSnapshot,
  formatBotAttribution,
  normalizeMcpUrl,
  type SetupBotRef,
  type SourceChatDependencies,
} from "../task-move-dependencies";

const botA: SetupBotRef = { chatId: "a", title: "Alpha", appearance: null };
const botB: SetupBotRef = { chatId: "b", title: "Beta", appearance: null };
const destination = {
  label: "Acme",
  kind: "team" as const,
  canEdit: true,
  transportReadOnly: false,
  targetHost: { hostId: "sandbox", label: "Acme sandbox", sandbox: true },
};
const facts = new Map<string, SourceChatDependencies>([
  [
    "a",
    {
      requestedSecrets: ["STRIPE_KEY", "stripe_key", "STRIPE_KEY"],
      mcpServers: [
        {
          name: "Local MCP",
          catalogueId: null,
          url: "HTTP://LOCALHOST:80/mcp/",
        },
      ],
    },
  ],
  [
    "b",
    {
      requestedSecrets: ["STRIPE_KEY"],
      mcpServers: [
        { name: "MCP renamed", catalogueId: null, url: "http://localhost/mcp" },
      ],
    },
  ],
  ["private", { requestedSecrets: ["PRIVATE_KEY"], mcpServers: [] }],
  ["left", { requestedSecrets: ["LEFT_KEY"], mcpServers: [] }],
]);

function makeServer(
  overrides: Partial<ConfigurationConnectorServer>,
): ConfigurationConnectorServer {
  return {
    serverId: "srv-1",
    name: "Configured MCP",
    transport: "http",
    url: "http://localhost/mcp",
    command: null,
    args: [],
    env: [],
    credential: {
      kind: "none",
      secretId: null,
      secretName: null,
      owned: false,
    },
    item: {
      key: "configured-mcp",
      revision: 1,
      toolToggles: {},
      offFor: [],
    },
    updatedAt: undefined,
    authType: "NO_AUTH",
    oauthConnected: false,
    oauthPresent: false,
    ...overrides,
  };
}

function pre(overrides: Partial<Parameters<typeof buildPreMoveSetup>[0]>) {
  return buildPreMoveSetup({
    movingBots: [botA, botB],
    sourceFactsByChatId: facts,
    bindingImpacts: [],
    destination,
    destinationSecrets: { status: "ok", names: new Set() },
    destinationConnectors: { status: "ok", services: [], servers: [] },
    ...overrides,
  });
}

describe("task move setup dependencies", () => {
  it("matches secret keys exactly and deduplicates only moving bots", () => {
    const model = pre({ movingBots: [botA, botB] });
    expect(
      model.secrets.map((row) => [row.key, row.bots.map((bot) => bot.chatId)]),
    ).toEqual([
      ["STRIPE_KEY", ["a", "b"]],
      ["stripe_key", ["a"]],
    ]);
    expect(formatBotAttribution(model.secrets[0]?.bots ?? [])).toBe("2 bots");
    expect(model.secrets[0]?.bots).toHaveLength(2);
    expect(model.secrets[0]?.bots.map((bot) => bot.title)).toEqual([
      "Alpha",
      "Beta",
    ]);
  });

  it("classifies destination secrets differently for sandbox and physical computers", () => {
    const sandbox = pre({
      movingBots: [botA],
      destinationSecrets: { status: "ok", names: new Set(["STRIPE_KEY"]) },
    });
    expect(sandbox.secrets.map((row) => [row.key, row.status])).toEqual([
      ["stripe_key", "missing"],
    ]);
    expect(sandbox.alreadyConfigured.map((item) => item.label)).toEqual([
      "STRIPE_KEY",
    ]);
    const physical = pre({
      movingBots: [botA],
      destination: {
        ...destination,
        targetHost: { hostId: "mac", label: "MacBook", sandbox: false },
      },
    });
    expect(physical.secrets.map((row) => row.status)).toEqual([
      "check-on-host",
      "check-on-host",
    ]);
  });

  it("matches MCP endpoints after normalizing scheme, host, default port, and trailing slash", () => {
    expect(normalizeMcpUrl("HTTP://LOCALHOST:80/mcp/")).toBe(
      "http://localhost/mcp",
    );
    expect(pre({ movingBots: [botA, botB] }).mcpServers).toMatchObject([
      { status: "missing", bots: [botA, botB] },
    ]);
    const model = pre({
      destinationConnectors: {
        status: "ok",
        services: [],
        servers: [makeServer({ url: "http://localhost/mcp/" })],
      },
    });
    expect(model.mcpServers).toHaveLength(0);
    expect(model.alreadyConfigured.map((item) => item.kind)).toEqual(["mcp"]);
  });

  it("falls back to case-folded MCP names and gives an explicit catalogue id priority over a URL", () => {
    const byName = pre({
      movingBots: [botA],
      sourceFactsByChatId: new Map([
        [
          "a",
          {
            requestedSecrets: [],
            mcpServers: [{ name: "Custom Tool", catalogueId: null, url: null }],
          },
        ],
      ]),
      destinationConnectors: {
        status: "ok",
        services: [],
        servers: [
          makeServer({
            name: "custom tool",
            url: null,
            item: {
              key: "custom-tool",
              revision: 1,
              toolToggles: {},
              offFor: [],
            },
          }),
        ],
      },
    });
    expect(byName.mcpServers).toHaveLength(0);
    expect(byName.alreadyConfigured.map((item) => item.kind)).toEqual(["mcp"]);

    const catalogueWins = pre({
      movingBots: [botA],
      sourceFactsByChatId: new Map([
        [
          "a",
          {
            requestedSecrets: [],
            mcpServers: [
              {
                name: "GitHub",
                catalogueId: "github",
                url: "https://custom.example/mcp",
              },
            ],
          },
        ],
      ]),
      destinationConnectors: {
        status: "ok",
        services: [],
        servers: [
          makeServer({
            name: "Custom endpoint",
            url: "https://custom.example/mcp",
          }),
        ],
      },
    });
    expect(catalogueWins.mcpServers.map((item) => item.status)).toEqual([
      "missing",
    ]);
  });

  it("distinguishes actionable Slack warnings, already-connected Slack, and provisional Jira triggers", () => {
    const bindingImpacts: ReadonlyArray<TaskMoveBindingImpact> = [
      {
        chatId: "a",
        provider: "slack",
        scopeLabel: "#eng",
        outcome: "may_pause",
        canConnectToPrevent: true,
      },
      {
        chatId: "a",
        provider: "slack",
        scopeLabel: "#ops",
        outcome: "may_pause",
        canConnectToPrevent: false,
      },
      {
        chatId: "a",
        provider: "jira",
        scopeLabel: "PAY",
        outcome: "may_pause",
        canConnectToPrevent: false,
      },
      {
        chatId: "a",
        provider: "discord",
        scopeLabel: null,
        outcome: "will_pause",
        canConnectToPrevent: true,
      },
    ];
    const model = pre({
      sourceFactsByChatId: new Map(),
      bindingImpacts,
    });
    expect(model.slackImpacts.map((row) => row.showOpenConnectors)).toEqual([
      true,
      false,
    ]);
    expect(model.slackWarningLine).toBe(
      "Slack #eng may pause unless Acme connects Slack first.",
    );
    expect(model.summaryLine).toBe(
      "Slack #ops may pause · 1 trigger may pause · 1 trigger will pause",
    );

    const alreadyConnectedSlack = pre({
      sourceFactsByChatId: new Map(),
      bindingImpacts: [
        {
          chatId: "a",
          provider: "slack",
          scopeLabel: "#ops",
          outcome: "may_pause",
          canConnectToPrevent: false,
        },
      ],
    });
    expect(alreadyConnectedSlack.slackWarningLine).toBeNull();
    expect(alreadyConnectedSlack.summaryLine).toBe("Slack #ops may pause");

    expect(
      pre({
        bindingImpacts,
        destination: { ...destination, canEdit: false },
      }).slackImpacts.every((row) => !row.showOpenConnectors),
    ).toBe(true);
    expect(
      pre({
        bindingImpacts,
        destination: {
          ...destination,
          canEdit: true,
          transportReadOnly: true,
        },
      }).slackImpacts[0]?.showOpenConnectors,
    ).toBe(false);
  });

  it("captures only supplied moving bots and clears live configured items after the move", () => {
    const snapshot = captureMoveSetupSnapshot({
      movingBots: [botA],
      sourceFactsByChatId: facts,
    });
    expect(snapshot.secrets.map((row) => row.key)).toEqual([
      "STRIPE_KEY",
      "stripe_key",
    ]);
    expect(
      snapshot.secrets.some(
        (row) => row.key === "PRIVATE_KEY" || row.key === "LEFT_KEY",
      ),
    ).toBe(false);
    const post = buildPostMoveSetup({
      snapshot,
      pausedThreads: [],
      botLookup: new Map([["a", botA]]),
      destination: {
        label: "Acme",
        kind: "team",
        canEdit: true,
        transportReadOnly: false,
        targetHostLabel: "Acme sandbox",
        targetIsSandbox: true,
      },
      destinationSecrets: {
        status: "ok",
        names: new Set(["STRIPE_KEY", "stripe_key"]),
      },
      destinationConnectors: {
        status: "ok",
        services: [],
        servers: [makeServer({ url: "http://localhost/mcp" })],
      },
    });
    expect(post.items).toEqual([]);
  });
});
