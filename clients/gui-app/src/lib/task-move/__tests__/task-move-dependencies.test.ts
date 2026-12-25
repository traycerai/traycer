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
  type ComputerSecretsRead,
  type DestinationSecretsRead,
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
    destinationSecrets: { status: "ok", names: new Set(), onComputers: "none" },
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

  it("distinguishes sandbox secrets from physical-host checks", () => {
    const sandbox = pre({
      movingBots: [botA],
      destinationSecrets: {
        status: "ok",
        names: new Set(["STRIPE_KEY"]),
        onComputers: "none",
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

  it("asks for a check of the computer once destination reads failed, and for nothing while they load, preserving paused bindings", () => {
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
    expect(loading.items.map((item) => item.kind)).toEqual(["paused-binding"]);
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
      },
      destinationSecrets: {
        status: "ok",
        names: new Set(),
        onComputers: "none",
      },
      destinationConnectors: {
        services: { status: "ok", services: [] },
        servers: { status: "ok", servers: [] },
      },
    });
    expect(viewer.items[0]?.kind).toBe("environment-secret");
    if (viewer.items[0]?.kind !== "environment-secret")
      throw new Error("expected sandbox secret");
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
      },
      destinationSecrets: {
        status: "ok",
        names: new Set(),
        onComputers: "none",
      },
      destinationConnectors: {
        services: { status: "ok", services: [] },
        servers: { status: "ok", servers: [] },
      },
    });
    expect(personal.items[0]?.kind).toBe("environment-secret");
    if (personal.items[0]?.kind !== "environment-secret")
      throw new Error("expected sandbox secret");
    expect(personal.items[0].readOnlyLine).toBe("Open on a Personal computer");
  });

  describe("a computer that gets the destination's secrets", () => {
    const COMPUTER = { label: "MacBook", sandbox: false };
    const NAMES = ["READY", "PARTS", "OWN_PATH", "ABSENT"];
    const onComputers: ComputerSecretsRead = new Map([
      ["READY", "released"],
      ["PARTS", "login_in_parts"],
    ]);
    const read = (computers: ComputerSecretsRead): DestinationSecretsRead => ({
      status: "ok",
      names: new Set(["READY", "PARTS", "OWN_PATH"]),
      onComputers: computers,
    });
    const before = (secrets: DestinationSecretsRead) =>
      pre({
        movingBots: [botA],
        sourceFactsByChatId: new Map([
          ["a", { requestedSecrets: NAMES, mcpServers: [] }],
        ]),
        destination: { ...destination, targetHost: COMPUTER },
        destinationSecrets: secrets,
      });
    const after = (secrets: DestinationSecretsRead) =>
      buildPostMoveSetup({
        snapshot: {
          movingBots: [{ chatId: "a", title: "Alpha" }],
          secrets: NAMES.map((key) => ({ key, botIds: ["a"] })),
          mcpServers: [],
        },
        pausedThreads: [],
        botLookup: new Map([["a", botA]]),
        destination: {
          label: "Acme",
          kind: "team",
          canEdit: true,
          transportReadOnly: false,
          targetHostLabel: COMPUTER.label,
          targetIsSandbox: false,
        },
        destinationSecrets: secrets,
        destinationConnectors: {
          services: { status: "ok", services: [] },
          servers: { status: "ok", servers: [] },
        },
      });

    it("counts a key as there only when the list says computers get it, and says why not otherwise", () => {
      const model = before(read(onComputers));
      expect(model.alreadyConfigured.map((item) => item.label)).toEqual([
        "READY",
      ]);
      expect(
        model.secrets.map((row) => [
          row.key,
          row.status,
          row.keptFromComputers,
        ]),
      ).toEqual([
        ["PARTS", "sandboxes-only", "login_in_parts"],
        ["OWN_PATH", "check-on-host", null],
        ["ABSENT", "missing", null],
      ]);
      expect(model.summaryLine).toBe(
        "1 secret missing · 1 secret for sandboxes only · Check OWN_PATH on MacBook",
      );
    });

    it("lists the same keys after the move", () => {
      expect(
        after(read(onComputers)).items.map((item) =>
          item.kind === "environment-secret"
            ? [item.key, item.kind, item.onSandbox, item.keptFromComputers]
            : [item.id, item.kind],
        ),
      ).toEqual([
        ["PARTS", "environment-secret", false, "login_in_parts"],
        ["physical-secret:OWN_PATH", "physical-secret"],
        ["ABSENT", "environment-secret", false, null],
      ]);
    });

    it("says nothing until it is known whether computers get secrets", () => {
      expect(before(read("loading")).secrets).toEqual([]);
      expect(after(read("loading")).items).toEqual([]);
    });

    it("asks for a check of every key where computers get none", () => {
      expect(before(read("none")).secrets.map((row) => row.status)).toEqual(
        NAMES.map(() => "check-on-host"),
      );
      expect(after(read("none")).items.map((item) => item.kind)).toEqual(
        NAMES.map(() => "physical-secret"),
      );
    });
  });
});
