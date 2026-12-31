import { describe, expect, it } from "vitest";
import {
  canonicalizeMcpEndpointUrl,
  connectorCatalogueIdForProvider,
} from "@traycer/protocol/environment/connector-catalogue";
import type { TaskMoveBindingImpact } from "@traycer/protocol/host/epic/task-move-cloud";
import {
  buildPostMoveSetup,
  buildPreMoveSetup,
  captureMoveSetupSnapshot,
  formatBotAttribution,
  type CapturedMoveSetupSnapshot,
  type SetupBotRef,
  type SourceChatDependencies,
} from "../task-move-dependencies";
import { makeServer } from "./task-move-fixtures";

const botA: SetupBotRef = { chatId: "a", title: "Alpha", appearance: null };
const botB: SetupBotRef = { chatId: "b", title: "Beta", appearance: null };
const destination = {
  label: "Acme",
  kind: "team" as const,
  canEdit: true,
  transportReadOnly: false,
  targetHost: { label: "Acme sandbox", sandbox: true },
  secretsReachComputers: false,
};
function sourceMcp(name: string, url: string, catalogueId: string | null) {
  const canonical = canonicalizeMcpEndpointUrl(url);
  if (canonical === null) throw new Error("expected valid MCP URL");
  return {
    name,
    catalogueId,
    endpointHash: canonical.endpointHash,
    hostname: canonical.hostname,
  };
}

const facts = new Map<string, SourceChatDependencies>([
  [
    "a",
    {
      requestedSecrets: ["STRIPE_KEY", "stripe_key", "STRIPE_KEY"],
      mcpServers: [sourceMcp("Local MCP", "HTTP://LOCALHOST:80/mcp/", null)],
    },
  ],
  [
    "b",
    {
      requestedSecrets: ["STRIPE_KEY"],
      mcpServers: [sourceMcp("MCP renamed", "http://localhost/mcp", null)],
    },
  ],
  ["private", { requestedSecrets: ["PRIVATE_KEY"], mcpServers: [] }],
  ["left", { requestedSecrets: ["LEFT_KEY"], mcpServers: [] }],
]);

function pre(overrides: Partial<Parameters<typeof buildPreMoveSetup>[0]>) {
  return buildPreMoveSetup({
    movingBots: [botA, botB],
    sourceFactsByChatId: facts,
    bindingImpacts: [],
    destination,
    destinationSecrets: {
      status: "ok",
      names: new Set(),
      computerNames: new Set(),
    },
    destinationConnectors: {
      services: { status: "ok", services: [] },
      servers: { status: "ok", servers: [] },
    },
    ...overrides,
  });
}

describe("task move setup dependencies", () => {
  it("matches secrets exactly and attributes deduplicated items to moving bots", () => {
    const model = pre({ movingBots: [botA, botB] });
    expect(
      model.secrets.map((row) => [row.key, row.bots.map((bot) => bot.chatId)]),
    ).toEqual([
      ["STRIPE_KEY", ["a", "b"]],
      ["stripe_key", ["a"]],
    ]);
    expect(formatBotAttribution(model.secrets[0]?.bots ?? [])).toBe("2 bots");
  });

  it("is still checking while a read that something the bots use depends on is out", () => {
    const secretsOut = { destinationSecrets: { status: "loading" as const } };
    const connectorsOut = {
      destinationConnectors: {
        services: { status: "loading" as const },
        servers: { status: "loading" as const },
      },
    };
    expect(pre({}).checking).toBe(false);
    expect(pre(secretsOut).checking).toBe(true);
    expect(pre(connectorsOut).checking).toBe(true);
    // Nothing the bots use waits for either.
    expect(
      pre({ movingBots: [], ...secretsOut, ...connectorsOut }).checking,
    ).toBe(false);
  });

  it("distinguishes sandbox secrets from physical-host checks", () => {
    const sandbox = pre({
      movingBots: [botA],
      destinationSecrets: {
        status: "ok",
        names: new Set(["STRIPE_KEY"]),
        computerNames: new Set(["STRIPE_KEY"]),
      },
    });
    expect(sandbox.secrets.map((row) => [row.key, row.status])).toEqual([
      ["stripe_key", "missing"],
    ]);
    const physical = pre({
      movingBots: [botA],
      destination: {
        ...destination,
        targetHost: { label: "MacBook", sandbox: false },
      },
    });
    expect(physical.secrets.map((row) => row.status)).toEqual([
      "check-on-host",
      "check-on-host",
    ]);
  });

  it.each([
    {
      read: {
        status: "ok" as const,
        names: new Set(["STRIPE_KEY"]),
        computerNames: new Set(["STRIPE_KEY"]),
      },
    },
    { read: { status: "unavailable" as const } },
    { read: { status: "loading" as const } },
  ])(
    "checks a computer like a sandbox once secrets reach computers ($read.status)",
    ({ read }) => {
      const on = (sandbox: boolean) =>
        pre({
          movingBots: [botA],
          destination: {
            ...destination,
            targetHost: { label: "MacBook", sandbox },
            secretsReachComputers: true,
          },
          destinationSecrets: read,
        });
      expect(on(false)).toEqual(on(true));
    },
  );

  it("counts and clears a computer's secrets by the destination's own once they reach it", () => {
    const model = pre({
      movingBots: [botA],
      destination: {
        ...destination,
        targetHost: { label: "MacBook", sandbox: false },
        secretsReachComputers: true,
      },
      destinationSecrets: {
        status: "ok",
        names: new Set(["STRIPE_KEY"]),
        computerNames: new Set(["STRIPE_KEY"]),
      },
    });
    expect(model.secrets.map((row) => [row.key, row.status])).toEqual([
      ["stripe_key", "missing"],
    ]);
    expect(model.alreadyConfigured.map((item) => item.label)).toEqual([
      "STRIPE_KEY",
    ]);
    expect(model.summaryLine).toContain("1 secret missing");
    expect(model.summaryLine).not.toContain("MacBook");
  });

  it.each([
    { target: "MacBook", sandbox: false, status: "check-on-host" },
    { target: "Acme sandbox", sandbox: true, status: "configured" },
  ])(
    "never calls a secret that stays on sandboxes configured on a computer ($target)",
    ({ target, sandbox, status }) => {
      const model = pre({
        movingBots: [botA],
        destination: {
          ...destination,
          targetHost: { label: target, sandbox },
          secretsReachComputers: true,
        },
        destinationSecrets: {
          status: "ok",
          names: new Set(["STRIPE_KEY", "stripe_key"]),
          computerNames: new Set(["stripe_key"]),
        },
      });
      expect(
        model.secrets.map((row) => [row.key, row.status, row.targetHostLabel]),
      ).toEqual(
        status === "configured" ? [] : [["STRIPE_KEY", status, target]],
      );
      expect(model.alreadyConfigured.map((item) => item.label)).toEqual(
        status === "configured" ? ["STRIPE_KEY", "stripe_key"] : ["stripe_key"],
      );
    },
  );

  it("matches canonical endpoint identity without folding path case", () => {
    const normal = canonicalizeMcpEndpointUrl(
      "HTTP://user:pass@LOCALHOST:80/A/?q=1#part",
    );
    const equivalent = canonicalizeMcpEndpointUrl("http://localhost/A");
    const lowerPath = canonicalizeMcpEndpointUrl("http://localhost/a");
    expect(normal?.endpointHash).toBe(equivalent?.endpointHash);
    expect(normal?.endpointHash).not.toBe(lowerPath?.endpointHash);
    const model = pre({
      movingBots: [botA, botB],
      destinationConnectors: {
        services: { status: "ok", services: [] },
        servers: {
          status: "ok",
          servers: [
            makeServer({
              name: "Configured MCP",
              url: "http://localhost/mcp///",
              itemKey: "configured-mcp",
              overrides: {},
            }),
          ],
        },
      },
    });
    expect(model.mcpServers).toHaveLength(0);
    expect(model.alreadyConfigured.map((item) => item.kind)).toEqual(["mcp"]);
  });

  it.each([
    sourceMcp("Chat", "https://mcp.slack.com/mcp", "slack"),
    sourceMcp("Chat", "https://mcp.slack.com/mcp", null),
    { name: "Chat", catalogueId: null, endpointHash: null, hostname: null },
  ])(
    "ignores an omitted destination server for $catalogueId and $endpointHash",
    (source) => {
      const model = pre({
        movingBots: [botA],
        sourceFactsByChatId: new Map([
          ["a", { requestedSecrets: [], mcpServers: [source] }],
        ]),
        destinationConnectors: {
          services: { status: "ok", services: [] },
          servers: {
            status: "ok",
            servers: [
              makeServer({
                name: "Chat",
                url: "https://mcp.slack.com/mcp",
                itemKey: "chat",
                overrides: {
                  authType: "OAUTH",
                  oauthConnected: true,
                  omittedFromComputers: true,
                },
              }),
            ],
          },
        },
      });
      expect(model.mcpServers.map((item) => item.name)).toEqual([
        source.catalogueId === "slack" ? "Slack" : "Chat",
      ]);
    },
  );

  it("uses catalogue identity before endpoint and only clears an actually configured endpoint", () => {
    const githubId = connectorCatalogueIdForProvider("github");
    if (githubId === null) throw new Error("expected GitHub catalogue id");
    const configuredHash = sourceMcp(
      "custom",
      "https://custom.example/one",
      null,
    ).endpointHash;
    const unmatchedHash = sourceMcp(
      "github",
      "https://custom.example/two",
      githubId,
    ).endpointHash;
    const model = pre({
      movingBots: [botA],
      sourceFactsByChatId: new Map([
        [
          "a",
          {
            requestedSecrets: [],
            mcpServers: [
              {
                name: "custom",
                catalogueId: null,
                endpointHash: configuredHash,
                hostname: "custom.example",
              },
              {
                name: "GitHub",
                catalogueId: githubId,
                endpointHash: unmatchedHash,
                hostname: "custom.example",
              },
            ],
          },
        ],
      ]),
      destinationConnectors: {
        services: { status: "ok", services: [] },
        servers: {
          status: "ok",
          servers: [
            makeServer({
              name: "Configured",
              url: "https://custom.example/one",
              itemKey: "configured",
              overrides: {},
            }),
          ],
        },
      },
    });
    expect(model.mcpServers.map((item) => item.name)).toEqual(["GitHub"]);
  });

  it("uses case-folded names only when source identity has no catalogue or endpoint", () => {
    const model = pre({
      movingBots: [botA],
      sourceFactsByChatId: new Map([
        [
          "a",
          {
            requestedSecrets: [],
            mcpServers: [
              {
                name: "Custom Tool",
                catalogueId: null,
                endpointHash: null,
                hostname: null,
              },
            ],
          },
        ],
      ]),
      destinationConnectors: {
        services: { status: "ok", services: [] },
        servers: {
          status: "ok",
          servers: [
            makeServer({
              name: "custom tool",
              url: null,
              itemKey: "custom-tool",
              overrides: {},
            }),
          ],
        },
      },
    });
    expect(model.mcpServers).toHaveLength(0);
  });

  it("shows Slack connector actions only for editable non-transport-read-only destinations", () => {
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
        canConnectToPrevent: true,
      },
    ];
    expect(
      pre({ sourceFactsByChatId: new Map(), bindingImpacts }).slackImpacts.map(
        (row) => row.showOpenConnectors,
      ),
    ).toEqual([true, false]);
    expect(
      pre({
        sourceFactsByChatId: new Map(),
        bindingImpacts,
        destination: { ...destination, canEdit: false },
      }).slackImpacts[0]?.showOpenConnectors,
    ).toBe(false);
    expect(
      pre({
        sourceFactsByChatId: new Map(),
        bindingImpacts,
        destination: { ...destination, transportReadOnly: true },
      }).slackImpacts[0]?.showOpenConnectors,
    ).toBe(false);
  });

  it("counts only the link that will pause and reports the one that keeps running last", () => {
    const model = pre({
      sourceFactsByChatId: new Map(),
      bindingImpacts: [
        {
          chatId: "a",
          provider: "linear",
          scopeLabel: "OPS",
          outcome: "may_pause",
          keepsRunning: true,
          canConnectToPrevent: false,
        },
        {
          chatId: "a",
          provider: "linear",
          scopeLabel: "ENG",
          outcome: "will_pause",
          canConnectToPrevent: false,
        },
      ],
    });
    expect(model.summaryLine).toBe(
      "1 trigger will pause · 1 connection keeps running",
    );
    expect(model.hasGaps).toBe(true);
  });

  it("reports rows but no gaps when every link keeps running", () => {
    const model = pre({
      sourceFactsByChatId: new Map(),
      bindingImpacts: [
        {
          chatId: "a",
          provider: "slack",
          scopeLabel: "#eng",
          outcome: "may_pause",
          keepsRunning: true,
          canConnectToPrevent: false,
        },
        {
          chatId: "a",
          provider: "jira",
          scopeLabel: "PAY",
          outcome: "may_pause",
          keepsRunning: true,
          canConnectToPrevent: false,
        },
      ],
    });
    expect(model.hasGaps).toBe(false);
    expect(model.hasRows).toBe(true);
    expect(model.summaryLine).toBe("2 connections keep running");
    expect(model.slackWarningLine).toBeNull();
  });

  it("keeps an unscoped link that keeps running apart from one that will pause", () => {
    const model = pre({
      sourceFactsByChatId: new Map(),
      bindingImpacts: [
        {
          chatId: "a",
          provider: "linear",
          scopeLabel: null,
          outcome: "may_pause",
          keepsRunning: true,
          canConnectToPrevent: false,
        },
        {
          chatId: "a",
          provider: "linear",
          scopeLabel: null,
          outcome: "will_pause",
          canConnectToPrevent: false,
        },
      ],
    });
    expect(model.otherBindings.map((row) => row.outcome)).toEqual([
      "keeps_running",
      "will_pause",
    ]);
  });

  it("still counts a will_pause link as pausing when it also says it keeps running", () => {
    const model = pre({
      sourceFactsByChatId: new Map(),
      bindingImpacts: [
        {
          chatId: "a",
          provider: "linear",
          scopeLabel: "ENG",
          outcome: "will_pause",
          keepsRunning: true,
          canConnectToPrevent: false,
        },
      ],
    });
    expect(model.summaryLine).toBe("1 trigger will pause");
    expect(model.hasGaps).toBe(true);
  });

  it("captures safe snapshots and filters private or left-behind dependencies", () => {
    const privatePath =
      "https://custom.example/private/raw/path?token=never-store";
    const snapshot = captureMoveSetupSnapshot({
      movingBots: [botA],
      sourceFactsByChatId: new Map([
        [
          "a",
          {
            requestedSecrets: ["STRIPE_KEY"],
            mcpServers: [sourceMcp("Custom MCP", privatePath, null)],
          },
        ],
      ]),
    });
    expect(snapshot.secrets.map((row) => row.key)).toEqual(["STRIPE_KEY"]);
    expect(snapshot.mcpServers[0]).toMatchObject({
      name: "Custom MCP",
      hostname: "custom.example",
    });
    expect(JSON.stringify(snapshot)).not.toContain("/private/raw/path");
    expect(JSON.stringify(snapshot)).not.toContain("token=never-store");
    expect(
      snapshot.secrets.some(
        (row) => row.key === "PRIVATE_KEY" || row.key === "LEFT_KEY",
      ),
    ).toBe(false);
  });

  it("skips unverified sandbox rows while destination reads load or fail, preserving physical checks and paused bindings", () => {
    const snapshot = captureMoveSetupSnapshot({
      movingBots: [botA],
      sourceFactsByChatId: facts,
    });
    const input = {
      snapshot,
      pausedThreads: [
        { chatId: "a", provider: "slack" as const, scopeLabel: "#eng" },
      ],
      botLookup: new Map([["a", botA]]),
      destination: {
        label: "Acme",
        kind: "team" as const,
        canEdit: true,
        transportReadOnly: false,
        targetHostLabel: "MacBook",
        targetIsSandbox: false,
        secretsReachComputers: false,
      },
    };
    const loading = buildPostMoveSetup({
      ...input,
      destinationSecrets: { status: "loading" },
      destinationConnectors: {
        services: { status: "loading" },
        servers: { status: "loading" },
      },
    });
    expect(loading.items.map((item) => item.kind)).toEqual([
      "physical-secret",
      "physical-secret",
      "paused-binding",
    ]);
    const unavailable = buildPostMoveSetup({
      ...input,
      destinationSecrets: { status: "unavailable" },
      destinationConnectors: {
        services: { status: "unavailable" },
        servers: { status: "unavailable" },
      },
    });
    expect(unavailable.unavailableNote).toBe("Couldn’t check Acme setup");
    expect(unavailable.items.map((item) => item.kind)).toEqual([
      "physical-secret",
      "physical-secret",
      "paused-binding",
    ]);
    const unauthorized = buildPostMoveSetup({
      ...input,
      destinationSecrets: { status: "unauthorized" },
      destinationConnectors: {
        services: { status: "unauthorized" },
        servers: { status: "unauthorized" },
      },
    });
    expect(unauthorized.unavailableNote).toBeNull();
    expect(unauthorized.items.map((item) => item.kind)).toEqual([
      "physical-secret",
      "physical-secret",
      "paused-binding",
    ]);
  });

  it.each([
    {
      read: {
        status: "ok" as const,
        names: new Set(["OPENAI_KEY"]),
        computerNames: new Set(["OPENAI_KEY"]),
      },
      items: [["environment-secret", "STRIPE_KEY"]],
      note: null,
    },
    {
      read: {
        status: "ok" as const,
        names: new Set(["OPENAI_KEY"]),
        computerNames: new Set<string>(),
      },
      items: [
        ["physical-secret", "OPENAI_KEY"],
        ["environment-secret", "STRIPE_KEY"],
      ],
      note: null,
    },
    {
      read: { status: "unavailable" as const },
      items: [],
      note: "Couldn’t check Acme setup",
    },
    { read: { status: "loading" as const }, items: [], note: null },
    { read: { status: "unauthorized" as const }, items: [], note: null },
  ])(
    "asks a computer that landed for the destination's missing secrets once they reach it ($read.status)",
    ({ read, items, note }) => {
      const model = buildPostMoveSetup({
        snapshot: {
          movingBots: [{ chatId: "a", title: "Alpha" }],
          secrets: [
            { key: "OPENAI_KEY", botIds: ["a"] },
            { key: "STRIPE_KEY", botIds: ["a"] },
          ],
          mcpServers: [],
        },
        pausedThreads: [],
        botLookup: new Map([["a", botA]]),
        destination: {
          label: "Acme",
          kind: "team",
          canEdit: true,
          transportReadOnly: false,
          targetHostLabel: "MacBook",
          targetIsSandbox: false,
          secretsReachComputers: true,
        },
        destinationSecrets: read,
        destinationConnectors: {
          services: { status: "ok", services: [] },
          servers: { status: "ok", servers: [] },
        },
      });
      expect(
        model.items.map((item) => [
          item.kind,
          item.kind === "environment-secret" || item.kind === "physical-secret"
            ? item.key
            : null,
        ]),
      ).toEqual(items);
      expect(model.unavailableNote).toBe(note);
    },
  );

  it("uses safe read-only copy for team viewers and transport-read-only Personal destinations", () => {
    const snapshot: CapturedMoveSetupSnapshot = {
      movingBots: [{ chatId: "a", title: "Alpha" }],
      secrets: [{ key: "STRIPE_KEY", botIds: ["a"] }],
      mcpServers: [],
    };
    const viewer = buildPostMoveSetup({
      snapshot,
      pausedThreads: [],
      botLookup: new Map([["a", botA]]),
      destination: {
        label: "Acme",
        kind: "team",
        canEdit: false,
        transportReadOnly: false,
        targetHostLabel: "Build box",
        targetIsSandbox: true,
        secretsReachComputers: false,
      },
      destinationSecrets: {
        status: "ok",
        names: new Set(),
        computerNames: new Set(),
      },
      destinationConnectors: {
        services: { status: "ok", services: [] },
        servers: { status: "ok", servers: [] },
      },
    });
    expect(viewer.items[0]?.kind).toBe("environment-secret");
    if (viewer.items[0]?.kind !== "environment-secret")
      throw new Error("expected environment secret");
    expect(viewer.items[0].readOnlyLine).toBe("Ask an admin or editor in Acme");
    const personal = buildPostMoveSetup({
      snapshot,
      pausedThreads: [],
      botLookup: new Map([["a", botA]]),
      destination: {
        label: "Personal",
        kind: "personal",
        canEdit: true,
        transportReadOnly: true,
        targetHostLabel: "MacBook",
        targetIsSandbox: true,
        secretsReachComputers: false,
      },
      destinationSecrets: {
        status: "ok",
        names: new Set(),
        computerNames: new Set(),
      },
      destinationConnectors: {
        services: { status: "ok", services: [] },
        servers: { status: "ok", servers: [] },
      },
    });
    expect(personal.items[0]?.kind).toBe("environment-secret");
    if (personal.items[0]?.kind !== "environment-secret")
      throw new Error("expected environment secret");
    expect(personal.items[0].readOnlyLine).toBe("Open on a Personal computer");
  });
});
