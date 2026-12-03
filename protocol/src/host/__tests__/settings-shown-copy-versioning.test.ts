import { describe, expect, it } from "vitest";
import {
  downgradeResponseAcrossMajors,
  upgradeResponseToVersion,
} from "@traycer/protocol/framework/versioned-rpc";
import { hostRpcRegistry } from "@traycer/protocol/host";
import { createDefaultFallbackPolicy } from "@traycer/protocol/host/fallback-policy";
import {
  configAgentMemoriesResponseSchemaV10,
  configBrowserResponseSchemaV10,
  configEnvListResponseSchemaV10,
  configShellGetResponseSchemaV10,
} from "@traycer/protocol/host/config/schemas";
import {
  environmentAgentDefinitionsListResponseSchemaV10,
  environmentSetupGetResponseSchemaV10,
} from "@traycer/protocol/host/environment-schemas";
import { providersListResponseSchemaV1014Preimage } from "@traycer/protocol/host/provider-schemas";

interface CopyVersionCase {
  readonly name: string;
  readonly upgraded: () => object;
  readonly previousMinor: { parse(value: unknown): object };
  readonly shownRows: boolean;
}

function shownCopyCases(): readonly CopyVersionCase[] {
  const shell = hostRpcRegistry["config.shell.get"][1];
  const env = hostRpcRegistry["config.env.list"][1];
  const browser = hostRpcRegistry["config.browser.get"][1];
  const memories = hostRpcRegistry["config.agentMemories.get"][1];
  const providers = hostRpcRegistry["providers.list"][10];
  const fallback = hostRpcRegistry["providers.fallbackPolicy.get"][2];
  const setup = hostRpcRegistry["environment.setup.get"][1];
  const definitions = hostRpcRegistry["environment.agentDefinitions.list"][1];
  const source = { major: 1, minor: 0 } as const;

  return [
    {
      name: "config.shell.get",
      shownRows: true,
      upgraded: () =>
        upgradeResponseToVersion(
          hostRpcRegistry["config.shell.get"],
          source,
          { major: 1, minor: 2 },
          configShellGetResponseSchemaV10.parse({
            path: "/bin/sh",
            args: [],
            synthesised: false,
          }),
        ),
      previousMinor: shell.versions[1].contract.responseSchema,
    },
    {
      name: "config.env.list",
      shownRows: true,
      upgraded: () =>
        upgradeResponseToVersion(
          hostRpcRegistry["config.env.list"],
          source,
          { major: 1, minor: 1 },
          configEnvListResponseSchemaV10.parse({ entries: [] }),
        ),
      previousMinor: env.versions[0].contract.responseSchema,
    },
    {
      name: "config.browser.get",
      shownRows: false,
      upgraded: () =>
        upgradeResponseToVersion(
          hostRpcRegistry["config.browser.get"],
          source,
          { major: 1, minor: 1 },
          configBrowserResponseSchemaV10.parse({ agentAccess: true }),
        ),
      previousMinor: browser.versions[0].contract.responseSchema,
    },
    {
      name: "config.agentMemories.get",
      shownRows: false,
      upgraded: () =>
        upgradeResponseToVersion(
          hostRpcRegistry["config.agentMemories.get"],
          source,
          { major: 1, minor: 1 },
          configAgentMemoriesResponseSchemaV10.parse({
            enabled: false,
            revision: null,
            environmentId: null,
          }),
        ),
      previousMinor: memories.versions[0].contract.responseSchema,
    },
    {
      name: "providers.list",
      shownRows: true,
      upgraded: () =>
        upgradeResponseToVersion(
          hostRpcRegistry["providers.list"],
          { major: 10, minor: 14 },
          { major: 10, minor: 15 },
          providersListResponseSchemaV1014Preimage.parse({
            providers: [],
            native: null,
          }),
        ),
      previousMinor: providers.versions[14].contract.responseSchema,
    },
    {
      name: "providers.fallbackPolicy.get",
      shownRows: false,
      upgraded: () =>
        upgradeResponseToVersion(
          hostRpcRegistry["providers.fallbackPolicy.get"],
          { major: 2, minor: 1 },
          { major: 2, minor: 2 },
          hostRpcRegistry[
            "providers.fallbackPolicy.get"
          ][2].versions[1].contract.responseSchema.parse({
            policy: createDefaultFallbackPolicy(),
            storedPolicyUnreadable: false,
            inFlightCount: 0,
            source: "own",
          }),
        ),
      previousMinor: fallback.versions[1].contract.responseSchema,
    },
    {
      name: "environment.setup.get",
      shownRows: false,
      upgraded: () =>
        upgradeResponseToVersion(
          hostRpcRegistry["environment.setup.get"],
          source,
          { major: 1, minor: 1 },
          environmentSetupGetResponseSchemaV10.parse({ scripts: [] }),
        ),
      previousMinor: setup.versions[0].contract.responseSchema,
    },
    {
      name: "environment.agentDefinitions.list",
      shownRows: false,
      upgraded: () =>
        upgradeResponseToVersion(
          hostRpcRegistry["environment.agentDefinitions.list"],
          source,
          { major: 1, minor: 1 },
          environmentAgentDefinitionsListResponseSchemaV10.parse({
            definitions: [],
          }),
        ),
      previousMinor: definitions.versions[0].contract.responseSchema,
    },
  ];
}

describe("settings shown-copy response minors", () => {
  it("fills null for each older response and strips it on the previous minor", () => {
    for (const versionCase of shownCopyCases()) {
      const upgraded = versionCase.upgraded();
      expect(upgraded, versionCase.name).toHaveProperty("shownCopy", null);
      if (versionCase.shownRows) {
        expect(upgraded, versionCase.name).toHaveProperty("shownRows", null);
      }
      expect(
        versionCase.previousMinor.parse(upgraded),
        versionCase.name,
      ).not.toHaveProperty("shownCopy");
      if (versionCase.shownRows) {
        expect(
          versionCase.previousMinor.parse(upgraded),
          versionCase.name,
        ).not.toHaveProperty("shownRows");
      }
    }
  });

  it("composes the new providers.list and fallback-policy downgrades to old lines", () => {
    const copy = {
      environmentId: "environment-fixture",
      bindingGeneration: 2,
      sharingGeneration: 3,
      revision: 7,
    };
    const providersResponse = hostRpcRegistry[
      "providers.list"
    ][10].versions[15].contract.responseSchema.parse({
      providers: [],
      native: null,
      shownCopy: copy,
      shownRows: null,
    });
    const providersDowngrade = downgradeResponseAcrossMajors(
      hostRpcRegistry["providers.list"],
      10,
      9,
      providersResponse,
    );
    expect(providersDowngrade.ok).toBe(true);
    if (!providersDowngrade.ok) {
      throw new Error("providers.list@10.15 did not downgrade to major 9");
    }
    expect(providersDowngrade.value).not.toHaveProperty("shownCopy");
    expect(providersDowngrade.value).not.toHaveProperty("shownRows");

    const fallbackResponse = hostRpcRegistry[
      "providers.fallbackPolicy.get"
    ][2].versions[2].contract.responseSchema.parse({
      policy: createDefaultFallbackPolicy(),
      storedPolicyUnreadable: false,
      inFlightCount: 1,
      source: "team",
      shownCopy: copy,
    });
    const fallbackDowngrade = downgradeResponseAcrossMajors(
      hostRpcRegistry["providers.fallbackPolicy.get"],
      2,
      1,
      fallbackResponse,
    );
    expect(fallbackDowngrade.ok).toBe(true);
    if (!fallbackDowngrade.ok) {
      throw new Error(
        "providers.fallbackPolicy.get@2.2 did not downgrade to major 1",
      );
    }
    expect(fallbackDowngrade.value).not.toHaveProperty("shownCopy");
    expect(fallbackDowngrade.value).not.toHaveProperty("source");
  });

  it("upgrades environment.proposals@1.0 with a null copy and strips it back", () => {
    const proposals = hostRpcRegistry["environment.proposals"];
    const legacy = proposals[1].versions[0].contract.responseSchema.parse({
      proposals: [
        {
          proposal: {
            proposalId: "00000000-0000-4000-8000-000000000036",
            environmentId: "environment-fixture",
            hostId: "host-fixture",
            sharingGeneration: 3,
            kind: "variable",
            key: "API_TOKEN",
            os: "any",
            operation: "put",
            state: "proposed",
          },
          localOverride: false,
          deliveredRevision: null,
        },
      ],
    });
    const upgraded = upgradeResponseToVersion(
      proposals,
      { major: 1, minor: 0 },
      { major: 1, minor: 1 },
      legacy,
    );

    expect(upgraded.proposals[0]?.copy).toBeNull();
    const previous =
      proposals[1].versions[0].contract.responseSchema.parse(upgraded);
    expect(previous.proposals[0]).not.toHaveProperty("copy");
  });

  it("carries a row for any item name over the wire, __proto__ included", () => {
    const rows = [
      { key: "__proto__", os: "macos" },
      { key: "VARIABLE_KEY", os: "linux" },
    ];
    const wire = JSON.parse(
      JSON.stringify({
        entries: [],
        shownCopy: {
          environmentId: "environment-fixture",
          bindingGeneration: 2,
          sharingGeneration: 3,
          revision: 7,
        },
        shownRows: rows,
      }),
    );
    const received =
      hostRpcRegistry[
        "config.env.list"
      ][1].versions[1].contract.responseSchema.parse(wire);
    expect(received.shownRows).toEqual(rows);
  });
});
