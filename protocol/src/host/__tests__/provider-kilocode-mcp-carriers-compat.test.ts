import { describe, expect, it } from "vitest";

import { providersListResponseSchema } from "@traycer/protocol/host/provider-schemas";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import { providerNativeErrorCodeSchema } from "@traycer/protocol/host/provider-native-schemas";

const LIST_V1018 = hostRpcRegistry["providers.list"][10].versions[18].contract;
const NATIVE_MUTATE_V16 =
  hostRpcRegistry["providers.nativeMutate"][1].versions[6].contract;

/**
 * KiloCode native MCP carriers (`origin`, `coverage`, `decidedBy`, and the
 * `server_not_found` / `change_shadowed` error codes) on the surviving
 * `providers.list@10.18..10.20` and `providers.nativeMutate@1.6` contracts.
 */

const ORIGIN = {
  scope: "project",
  label: "Project settings",
  path: null,
  inherited: false,
  editable: true,
};
const DECIDED_BY = {
  pattern: "docs_*",
  action: "deny",
  label: "opencode.jsonc",
  path: null,
};
const COVERAGE = {
  complete: false,
  sources: [
    {
      label: "Managed settings",
      path: null,
      scope: "managed",
      outcome: "unsupported",
      reason: "Not readable here.",
    },
  ],
};

function tool(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    name: "search",
    description: null,
    inputSchema: null,
    enabled: true,
    readOnly: false,
    ...overrides,
  };
}

function server(
  toolOverrides: Record<string, unknown>,
  origin: Record<string, unknown> | undefined,
) {
  return {
    name: "docs",
    enabled: true,
    transport: { type: "http", url: "https://example.com/mcp", auth: null },
    status: "connected",
    statusSource: "probe",
    statusDetail: null,
    tools: [tool(toolOverrides)],
    discoveryPending: false,
    instructions: null,
    configOnly: false,
    stdioDegraded: false,
    ...(origin === undefined ? {} : { origin }),
  };
}

function listMcp(toolOverrides: Record<string, unknown>) {
  return {
    providers: [],
    native: {
      ok: true,
      kind: "mcp",
      servers: [server(toolOverrides, ORIGIN)],
      notices: [],
      coverage: COVERAGE,
    },
  };
}

function listDiscover(toolOverrides: Record<string, unknown>) {
  return {
    providers: [],
    native: {
      ok: true,
      kind: "mcpDiscover",
      server: server(toolOverrides, ORIGIN),
    },
  };
}

function mutateMcp(toolOverrides: Record<string, unknown>) {
  return {
    result: {
      ok: true,
      kind: "mcp",
      servers: [server(toolOverrides, ORIGIN)],
      notices: [],
      coverage: COVERAGE,
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function firstOf(value: unknown): Record<string, unknown> {
  if (!Array.isArray(value)) throw new Error("expected an array");
  const first: unknown = value[0];
  if (!isRecord(first)) throw new Error("expected a record");
  return first;
}

function firstServer(native: unknown): Record<string, unknown> {
  if (!isRecord(native)) throw new Error("expected a native record");
  const direct = native["server"];
  if (isRecord(direct)) return direct;
  return firstOf(native["servers"]);
}

function firstTool(row: Record<string, unknown>): Record<string, unknown> {
  return firstOf(row["tools"]);
}

describe("providers.list carries origin, coverage and decidedBy", () => {
  it("keeps all three on the mcp arm", () => {
    const parsed = LIST_V1018.responseSchema.parse(
      listMcp({ decidedBy: DECIDED_BY }),
    );
    const native = parsed.native;
    expect(native).toMatchObject({ kind: "mcp", coverage: COVERAGE });
    const row = firstServer(native);
    expect(row["origin"]).toEqual(ORIGIN);
    expect(firstTool(row)["decidedBy"]).toEqual(DECIDED_BY);
  });

  it("keeps all three on the mcpDiscover arm", () => {
    const parsed = LIST_V1018.responseSchema.parse(
      listDiscover({ decidedBy: DECIDED_BY }),
    );
    const row = firstServer(parsed.native);
    expect(row["origin"]).toEqual(ORIGIN);
    expect(firstTool(row)["decidedBy"]).toEqual(DECIDED_BY);
  });

  it("accepts a tool with no matching rule as decidedBy null (A44)", () => {
    const withNull = LIST_V1018.responseSchema.parse(
      listMcp({ decidedBy: null }),
    );
    expect(firstTool(firstServer(withNull.native))["decidedBy"]).toBeNull();
    const discoverNull = LIST_V1018.responseSchema.parse(
      listDiscover({ decidedBy: null }),
    );
    expect(firstTool(firstServer(discoverNull.native))["decidedBy"]).toBeNull();
  });

  it("reads an absent decidedBy, origin and coverage as null (old host)", () => {
    const bare = server({}, undefined);
    const parsed = LIST_V1018.responseSchema.parse({
      providers: [],
      native: { ok: true, kind: "mcp", servers: [bare] },
    });
    const native = parsed.native;
    expect(native).toMatchObject({ kind: "mcp", coverage: null });
    const row = firstServer(native);
    expect(row["origin"] ?? null).toBeNull();
    expect(firstTool(row)["decidedBy"] ?? null).toBeNull();
  });

  it("rejects a malformed origin scope and an unknown coverage outcome", () => {
    const badOrigin = {
      providers: [],
      native: {
        ok: true,
        kind: "mcp",
        servers: [server({}, { ...ORIGIN, scope: "nowhere" })],
      },
    };
    expect(LIST_V1018.responseSchema.safeParse(badOrigin).success).toBe(false);
    const badCoverage = {
      ...listMcp({}),
      native: {
        ...listMcp({}).native,
        coverage: {
          complete: true,
          sources: [{ ...COVERAGE.sources[0], outcome: "mystery" }],
        },
      },
    };
    expect(LIST_V1018.responseSchema.safeParse(badCoverage).success).toBe(
      false,
    );
  });
});

describe("providers.nativeMutate@1.6 carries the new fields", () => {
  it("keeps origin, coverage and decidedBy (null and set) on 1.6", () => {
    for (const decidedBy of [DECIDED_BY, null]) {
      const parsed = NATIVE_MUTATE_V16.responseSchema.parse(
        mutateMcp({ decidedBy }),
      );
      expect(parsed.result).toMatchObject({ kind: "mcp", coverage: COVERAGE });
      const row = firstServer(parsed.result);
      expect(row["origin"]).toEqual(ORIGIN);
      expect(firstTool(row)["decidedBy"]).toEqual(decidedBy);
    }
  });
});

describe("new error codes on providers.list and providers.nativeMutate (A37)", () => {
  const NEW_CODES = ["server_not_found", "change_shadowed"] as const;

  it("the live enum includes both", () => {
    for (const code of NEW_CODES) {
      expect(providerNativeErrorCodeSchema.safeParse(code).success).toBe(true);
    }
  });

  it("providers.list@10.18..10.20 and providers.nativeMutate@1.6 accept them as typed refusals", () => {
    for (const code of NEW_CODES) {
      const refusal = { ok: false, code, detail: "Not changed." };
      expect(
        providersListResponseSchema.safeParse({
          providers: [],
          native: refusal,
        }).success,
      ).toBe(true);
      expect(
        LIST_V1018.responseSchema.safeParse({
          providers: [],
          native: refusal,
        }).success,
      ).toBe(true);
      expect(
        NATIVE_MUTATE_V16.responseSchema.safeParse({ result: refusal }).success,
      ).toBe(true);
    }
  });
});
