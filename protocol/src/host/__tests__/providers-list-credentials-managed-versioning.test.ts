import { describe, expect, it } from "vitest";
import { providersListResponseSchema } from "@traycer/protocol/host/provider-schemas";

/**
 * `providers.list` carries the legacy `credentialsManagedInAccount` key as an
 * optional boolean and parses `managedLines` / `selected.line` with defensive
 * fallbacks for malformed or non-bundled line entries.
 */

describe("providers.list live response", () => {
  it.each([true, false])("keeps credentialsManagedInAccount %s", (flag) => {
    const parsed = providersListResponseSchema.parse({
      providers: [],
      credentialsManagedInAccount: flag,
    });
    expect(parsed.credentialsManagedInAccount).toBe(flag);
  });

  it("parses a response without the key and leaves it absent", () => {
    const parsed = providersListResponseSchema.parse({ providers: [] });
    expect(parsed.providers).toEqual([]);
    expect(parsed.credentialsManagedInAccount).toBeUndefined();
  });
});

const managedLine = {
  line: 1,
  candidate: {
    kind: "bundled",
    path: "",
    version: null,
    available: true,
    versionPending: false,
  },
  packId: "opencode",
  managedInstallState: null,
  managedVersions: null,
  managedVersionsUnavailable: null,
};

function opencodeRow(extra: Record<string, unknown>) {
  return {
    providerId: "opencode",
    enabled: true,
    disabledBy: null,
    selected: { kind: "bundled", line: 1 },
    candidates: [],
    auth: { status: "unknown", badgeText: null, label: null, detail: null },
    authPending: false,
    checkedAt: null,
    apiKey: { supported: false, configured: false, source: null },
    terminalAgentArgs: "",
    envOverrides: [],
    loginCapability: null,
    availabilityPending: false,
    nativeCapabilities: {
      supportedTabs: ["general", "env", "usage"],
      mcp: null,
      plugins: null,
      skills: null,
    },
    ...extra,
  };
}

describe("providers.list managedLines and selected.line", () => {
  const payload = {
    providers: [
      opencodeRow({
        managedLines: [managedLine, { ...managedLine, line: 2 }],
      }),
    ],
  };

  it("keeps managedLines and selected.line on live providers.list", () => {
    const row = providersListResponseSchema.parse(payload).providers[0];
    expect(row?.managedLines?.map((entry) => entry.line)).toEqual([1, 2]);
    expect(row?.selected).toEqual({ kind: "bundled", line: 1 });
  });

  it("refuses a managed line whose candidate is not the bundled one", () => {
    const row = providersListResponseSchema.parse({
      providers: [
        opencodeRow({
          managedLines: [
            {
              ...managedLine,
              candidate: { ...managedLine.candidate, kind: "path" },
            },
          ],
        }),
      ],
    }).providers[0];
    expect(row?.managedLines).toEqual([]);
  });

  it("reads a malformed managedLines as empty", () => {
    const row = providersListResponseSchema.parse({
      providers: [opencodeRow({ managedLines: "nope" })],
    }).providers[0];
    expect(row?.managedLines).toEqual([]);
  });
});
