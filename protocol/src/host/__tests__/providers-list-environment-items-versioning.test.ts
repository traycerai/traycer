import { describe, expect, it } from "vitest";
import { providersListResponseSchema } from "@traycer/protocol/host/provider-schemas";

/**
 * `providers.list` carries the envelope's `environmentItems`, identifying the
 * environment item each account and MCP server edits.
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

describe("providers.list environment items", () => {
  it("keeps a full list's items and leaves them absent when omitted", () => {
    const parsed = providersListResponseSchema.parse({
      providers: [],
      environmentItems: ENVIRONMENT_ITEMS,
    });
    expect(parsed.environmentItems).toEqual(ENVIRONMENT_ITEMS);
    expect(
      Object.hasOwn(
        providersListResponseSchema.parse({ providers: [] }),
        "environmentItems",
      ),
    ).toBe(false);
  });
});
