import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import {
  providersListResponseSchema,
  providersListResponseSchemaV1014Preimage,
} from "@traycer/protocol/host/provider-schemas";

/**
 * `providers.list@10.15`: the envelope's `environmentItems`, the item each
 * account's and MCP server's acts edit. A new KEY: a 10.14 peer's frozen parse
 * strips it, and a 10.14 computer's answer arrives without it, which the app
 * reads as every such act staying that computer's own.
 */

const ENVIRONMENT_ITEMS = {
  placement: { kind: "environment", environmentId: "environment-a" },
  profiles: [
    {
      providerId: "claude-code",
      profileId: "p1",
      itemKey: "claude:environment-profile-1",
      renames: true,
    },
  ],
  mcpServers: [
    {
      providerId: "codex",
      name: "linear",
      itemKey: "linear",
      togglesTools: false,
    },
  ],
};

describe("providers.list@10.15 environment items", () => {
  it("keeps a full list's items", () => {
    const parsed = providersListResponseSchema.parse({
      providers: [],
      environmentItems: ENVIRONMENT_ITEMS,
    });
    expect(parsed.environmentItems).toEqual(ENVIRONMENT_ITEMS);
  });

  it("strips the items from a frozen 10.14 parse", () => {
    const parsed = providersListResponseSchemaV1014Preimage.parse({
      providers: [],
      environmentItems: ENVIRONMENT_ITEMS,
    });
    expect(Object.hasOwn(parsed, "environmentItems")).toBe(false);
  });

  it("upgrades a 10.14 answer without items", () => {
    const bridge =
      hostRpcRegistry["providers.list"][10].versions[15]
        .upgradeFromPreviousVersion;
    const upgraded = bridge.upgradeResponse(
      providersListResponseSchemaV1014Preimage.parse({ providers: [] }),
    );
    expect(Object.hasOwn(upgraded, "environmentItems")).toBe(false);
  });
});
