import { describe, expect, it } from "vitest";
import {
  downgradeRequestAcrossMajors,
  upgradeRequestToVersion,
} from "@traycer/protocol/framework/index";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import {
  downgradeProviderCliStateToV10,
  providerAdvisoryKindSchema,
  providerAdvisorySchema,
  providerCliStateSchema,
  providerCliStateSchemaV10,
  providerManagedInstallErrorReasonSchema,
  providerManagedInstallStateSchema,
  providerMutationCliStateSchemaV20,
  providerMutationCliStateSchemaV21,
  providerLoginCapabilitySchema,
  providerLoginCapabilitySchemaV40,
  providerVersionVisibilitySchema,
  providersEnsurePackRequestSchemaV11,
  providersEnsurePackResponseSchema,
  providersListResponseSchema,
  providersSetEnabledResponseSchema,
  providersStartTerminalLoginRequestSchema,
  providersStartTerminalLoginRequestSchemaV20,
  providersStartTerminalLoginResponseSchema,
} from "@traycer/protocol/host/provider-schemas";
import {
  providersStartTerminalLoginDowngradeV20ToV10,
  providersStartTerminalLoginUpgradeV10ToV20,
} from "@traycer/protocol/host/registry";

/**
 * Provider pack registry protocol coverage: the managed-install
 * lifecycle, aggregated version-visibility, and dormant Phase-2 advisory
 * fields are additive on the live `ProviderCliState` shape only - a host that
 * predates the provider pack registry (or any already-frozen v1.0/v2.0/v3.0
 * wire line) never carries them, and every downgrade bridge that targets a
 * frozen/strict pre-registry wire shape must strip the new fields instead of
 * failing the parse.
 */

function providerState(providerId: string) {
  return {
    providerId,
    enabled: true,
    disabledBy: null,
    selected: { kind: "bundled" as const },
    candidates: [],
    auth: {
      status: "unknown" as const,
      badgeText: null,
      label: null,
      detail: null,
    },
    authPending: false,
    checkedAt: null,
    apiKey: { supported: false, configured: false, source: null },
    terminalAgentArgs: "",
    envOverrides: [],
    loginCapability: null,
  };
}

describe("cliBinaryResolved additive field (binary-absent explanation)", () => {
  it("total-decodes a genuinely missing key to undefined, never throwing", () => {
    // An old host omits the key; the client reads undefined as "true" (no
    // notice) via `?? true` / the field's quiet default. A throw here would
    // drop every provider on an old host.
    const parsed = providerCliStateSchema.parse(providerState("claude-code"));
    expect(parsed.cliBinaryResolved).toBeUndefined();
  });

  it("catches a garbage value to true rather than throwing", () => {
    // `.catch(true)` is the backward-safety half: a mid-rollout host sending
    // a non-boolean must not break providers.list for every client.
    for (const garbage of ["yes", null, 1, {}] as const) {
      const parsed = providerCliStateSchema.parse({
        ...providerState("cursor"),
        cliBinaryResolved: garbage,
      });
      expect(parsed.cliBinaryResolved).toBe(true);
    }
  });

  it("parses an explicit false and true", () => {
    expect(
      providerCliStateSchema.parse({
        ...providerState("cursor"),
        cliBinaryResolved: false,
      }).cliBinaryResolved,
    ).toBe(false);
    expect(
      providerCliStateSchema.parse({
        ...providerState("cursor"),
        cliBinaryResolved: true,
      }).cliBinaryResolved,
    ).toBe(true);
  });

  it("downgradeProviderCliStateToV10 strips the key so the strict v1.0 parse still returns a state", () => {
    // providerCliStateSchemaV10 is a strictObject. A missed strip silently
    // drops EVERY provider for v1.0 clients - the key is unknown and the
    // whole row fails the parse. Use a pre-v2.0 provider id so the frozen
    // v1.0 providerId enum accepts the row after the strip.
    const state = providerCliStateSchema.parse({
      ...providerState("cursor"),
      cliBinaryResolved: false,
    });
    const downgraded = downgradeProviderCliStateToV10(state);
    expect(downgraded).not.toBeNull();
    expect(providerCliStateSchemaV10.safeParse(downgraded).success).toBe(true);
    expect(downgraded).not.toHaveProperty("cliBinaryResolved");
  });
});

describe("provider-pack-registry fields default for old (pre-registry) hosts", () => {
  it("providerCliStateSchema total-decodes a genuinely missing key to undefined, never throwing", () => {
    // `.optional()` keeps the key itself omittable in a TS object literal (so
    // host-side construction sites that predate this ticket don't need to be
    // touched); a caller that hasn't populated it yet should read this the
    // same as an explicit null (see the renderer's `?? null` normalization).
    const parsed = providerCliStateSchema.parse(providerState("claude-code"));
    expect(parsed.managedInstallState).toBeUndefined();
    expect(parsed.versionVisibility).toBeUndefined();
    expect(parsed.advisory).toBeUndefined();
  });

  it("providerCliStateSchema parses an explicit null for each field", () => {
    const parsed = providerCliStateSchema.parse({
      ...providerState("codex"),
      managedInstallState: null,
      versionVisibility: null,
      advisory: null,
    });
    expect(parsed.managedInstallState).toBeNull();
    expect(parsed.versionVisibility).toBeNull();
    expect(parsed.advisory).toBeNull();
  });

  it("tolerates an unknown future managedInstallState/advisory shape by falling back to null, never throwing", () => {
    const parsed = providerCliStateSchema.parse({
      ...providerState("codex"),
      managedInstallState: { status: "some-future-status" },
      advisory: { kind: "some-future-kind", detail: null },
    });
    expect(parsed.managedInstallState).toBeNull();
    expect(parsed.advisory).toBeNull();
  });
});

describe("providerManagedInstallStateSchema", () => {
  it("accepts absent/downloading/installed and rejects an out-of-range percent", () => {
    expect(
      providerManagedInstallStateSchema.safeParse({ status: "absent" }).success,
    ).toBe(true);
    expect(
      providerManagedInstallStateSchema.safeParse({
        status: "downloading",
        percent: 42,
      }).success,
    ).toBe(true);
    expect(
      providerManagedInstallStateSchema.safeParse({ status: "installed" })
        .success,
    ).toBe(true);
    expect(
      providerManagedInstallStateSchema.safeParse({
        status: "downloading",
        percent: 142,
      }).success,
    ).toBe(false);
  });

  // N13: a live sibling host owns the download under a per-cell lease, so this
  // host can see a transfer is in progress but cannot read the owner's
  // in-memory byte counter. `absent` would be a lie; `downloading` with no
  // percent is the honest observer state. If this parse ever fails, the
  // observing host has no way to report the truth at all.
  it("accepts downloading with a null percent (live-sibling observer state)", () => {
    const parsed = providerManagedInstallStateSchema.safeParse({
      status: "downloading",
      percent: null,
    });
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data).toEqual({ status: "downloading", percent: null });
  });

  it("still requires the percent KEY on downloading - null is a value, not an omission", () => {
    expect(
      providerManagedInstallStateSchema.safeParse({ status: "downloading" })
        .success,
    ).toBe(false);
  });

  it("accepts the error arm for every modeled reason, with and without a retry time", () => {
    for (const reason of providerManagedInstallErrorReasonSchema.options) {
      expect(
        providerManagedInstallStateSchema.safeParse({
          status: "error",
          reason,
          message: "boom",
          retryAtMs: 1_700_000_000_000,
        }).success,
      ).toBe(true);
    }
    // No scheduled automatic retry: the cell is stuck until a user-initiated
    // `providers.ensurePack`.
    expect(
      providerManagedInstallStateSchema.safeParse({
        status: "error",
        reason: "verification",
        message: "digest mismatch",
        retryAtMs: null,
      }).success,
    ).toBe(true);
  });

  it("rejects an unmodeled error reason and a partially-populated error arm", () => {
    expect(
      providerManagedInstallStateSchema.safeParse({
        status: "error",
        reason: "not-a-real-reason",
        message: "boom",
        retryAtMs: null,
      }).success,
    ).toBe(false);
    expect(
      providerManagedInstallStateSchema.safeParse({
        status: "error",
        reason: "network",
      }).success,
    ).toBe(false);
  });
});

// The whole point of the additive union: `providers.list@6.0` is the carrier
// line, so the new arms must survive an actual v6.0 response parse rather than
// only the standalone schema's.
describe("the new arms survive the providers.list@6.0 response parse", () => {
  it("carries a null-percent download and a full error arm through the live response schema", () => {
    const parsed = providersListResponseSchema.parse({
      providers: [
        {
          ...providerState("claude-code"),
          profiles: [],
          managedInstallState: { status: "downloading", percent: null },
        },
        {
          ...providerState("codex"),
          profiles: [],
          managedInstallState: {
            status: "error",
            reason: "disk-full",
            message: "ENOSPC writing pack.tar.zst",
            retryAtMs: 1_700_000_000_000,
          },
        },
      ],
    });
    expect(parsed.providers[0].managedInstallState).toEqual({
      status: "downloading",
      percent: null,
    });
    expect(parsed.providers[1].managedInstallState).toEqual({
      status: "error",
      reason: "disk-full",
      message: "ENOSPC writing pack.tar.zst",
      retryAtMs: 1_700_000_000_000,
    });
  });
});

// The accepted residual, asserted rather than merely documented: a client on
// any RELEASED line never sees the `error` arm at all, because every bridge
// down to a released target strips `managedInstallState` wholesale. What it
// renders is the plain `available` fallback - post-T7 a silently-unavailable
// row with no message. The `.catch(null)` path (below) is the narrower case of
// a client that negotiates 6.0 but predates this arm.
describe("malformed managedInstallState arm fallback", () => {
  it("tolerates an additive key on a recognized arm but nulls a malformed one", () => {
    // Why the fallback cannot be read as "any unexpected input nulls the
    // field": each arm is a plain `z.object`, so an unknown EXTRA key is
    // stripped and the arm survives - that is what lets a future arm add a
    // field without blanking this state on every older client.
    const additive = providerCliStateSchema.parse({
      ...providerState("codex"),
      managedInstallState: {
        status: "error",
        reason: "network",
        message: "registry unreachable",
        retryAtMs: null,
        retryAtMs2: "not a number",
      },
    });
    expect(additive.managedInstallState).toEqual({
      status: "error",
      reason: "network",
      message: "registry unreachable",
      retryAtMs: null,
    });

    // A wrong-typed KNOWN key is the opposite: the arm fails to parse, and
    // `.catch(null)` is what stands between it and a thrown response.
    const malformed = providerCliStateSchema.parse({
      ...providerState("codex"),
      managedInstallState: {
        status: "error",
        reason: "network",
        message: "registry unreachable",
        retryAtMs: "later",
      },
    });
    expect(malformed.managedInstallState).toBeNull();
  });

  it("nulls the arm when retryAtMs is not a non-negative integer instant", () => {
    // Guards the tightened `retryAtMs` constraint through the same `.catch(null)`
    // path: a fractional or negative epoch-ms is a producer bug, and degrading
    // to "no retry scheduled" beats surfacing a countdown to a nonsense instant.
    for (const retryAtMs of [-1, 1.5]) {
      const parsed = providerCliStateSchema.parse({
        ...providerState("codex"),
        managedInstallState: {
          status: "error",
          reason: "network",
          message: "registry unreachable",
          retryAtMs,
        },
      });
      expect(parsed.managedInstallState).toBeNull();
    }
  });
});

describe("providers.ensurePack is an additive optional method", () => {
  it("is registered, declares unsupported degradation, and stays out of the released floor", () => {
    const entry = hostRpcRegistry["providers.ensurePack"];
    expect(entry).toBeDefined();
    expect(entry.degrade).toEqual({ kind: "unsupported" });
    expect(RELEASED_FLOOR_METHOD_NAMES).not.toContain("providers.ensurePack");
  });

  it("accepts a providerId request and a nullable managedInstallState response", () => {
    expect(
      providersEnsurePackRequestSchemaV11.safeParse({
        providerId: "claude-code",
      }).success,
    ).toBe(true);
    expect(
      providersEnsurePackRequestSchemaV11.safeParse({
        providerId: "not-a-provider",
      }).success,
    ).toBe(false);
    expect(
      providersEnsurePackResponseSchema.parse({ managedInstallState: null })
        .managedInstallState,
    ).toBeNull();
    expect(
      providersEnsurePackResponseSchema.parse({
        managedInstallState: { status: "downloading", percent: null },
      }).managedInstallState,
    ).toEqual({ status: "downloading", percent: null });
  });
});

describe("providerVersionVisibilitySchema", () => {
  it("accepts a nonnegative differingSessionCount and rejects a negative one", () => {
    expect(
      providerVersionVisibilitySchema.safeParse({ differingSessionCount: 0 })
        .success,
    ).toBe(true);
    expect(
      providerVersionVisibilitySchema.safeParse({ differingSessionCount: 3 })
        .success,
    ).toBe(true);
    expect(
      providerVersionVisibilitySchema.safeParse({ differingSessionCount: -1 })
        .success,
    ).toBe(false);
  });
});

describe("providerAdvisorySchema (Phase-2 dormant vocabulary)", () => {
  it("accepts every dormant advisory kind", () => {
    for (const kind of providerAdvisoryKindSchema.options) {
      expect(
        providerAdvisorySchema.safeParse({ kind, detail: null }).success,
      ).toBe(true);
    }
  });

  it("rejects an unmodeled advisory kind", () => {
    expect(
      providerAdvisorySchema.safeParse({
        kind: "not-a-real-kind",
        detail: null,
      }).success,
    ).toBe(false);
  });
});

describe("provider-pack-registry fields downgrade to v1.0", () => {
  it("strips managedInstallState/versionVisibility/advisory before the strict v1.0 parse", () => {
    const state = providerCliStateSchema.parse({
      ...providerState("claude-code"),
      managedInstallState: { status: "downloading", percent: 50 },
      versionVisibility: { differingSessionCount: 2 },
      advisory: { kind: "stale-channel", detail: "channel unreachable" },
    });
    const downgraded = downgradeProviderCliStateToV10(state);
    expect(downgraded).not.toBeNull();
    // `providerCliStateSchemaV10` is a strict object - re-parsing the
    // downgraded value proves none of the new fields survived.
    expect(providerCliStateSchemaV10.safeParse(downgraded).success).toBe(true);
    expect(downgraded).not.toHaveProperty("managedInstallState");
    expect(downgraded).not.toHaveProperty("versionVisibility");
    expect(downgraded).not.toHaveProperty("advisory");
  });

  it("still downgrades a provider with none of the new fields set (old host build)", () => {
    const state = providerCliStateSchema.parse(providerState("codex"));
    const downgraded = downgradeProviderCliStateToV10(state);
    expect(downgraded).not.toBeNull();
    expect(downgraded).not.toHaveProperty("managedInstallState");
    expect(downgraded).not.toHaveProperty("versionVisibility");
    expect(downgraded).not.toHaveProperty("advisory");
  });
});

const stateWithRegistryFields = providerCliStateSchema.parse({
  ...providerState("claude-code"),
  managedInstallState: { status: "installed" },
  versionVisibility: { differingSessionCount: 1 },
  advisory: { kind: "row-incompatibility", detail: null },
});

describe("provider.* mutation lines never carry the provider-pack-registry fields", () => {
  it("providerMutationCliStateSchemaV20 drops the unmodeled keys on parse", () => {
    const parsed = providerMutationCliStateSchemaV20.parse(
      stateWithRegistryFields,
    );
    expect(parsed).not.toHaveProperty("managedInstallState");
    expect(parsed).not.toHaveProperty("versionVisibility");
    expect(parsed).not.toHaveProperty("advisory");
  });

  it("providerMutationCliStateSchemaV21 drops the unmodeled keys on parse but keeps profiles", () => {
    const parsed = providerMutationCliStateSchemaV21.parse({
      ...stateWithRegistryFields,
      profiles: [],
    });
    expect(parsed).not.toHaveProperty("managedInstallState");
    expect(parsed).not.toHaveProperty("versionVisibility");
    expect(parsed).not.toHaveProperty("advisory");
    // `profiles` DID ship on the 2.1 line - the pin freezes that wire as
    // released, it doesn't roll it back to 2.0.
    expect(parsed.profiles).toEqual([]);
  });

  it("strips the fields from a live-shaped host echo at the 2.1 wire boundary", () => {
    const onWire = providersSetEnabledResponseSchema.parse({
      state: stateWithRegistryFields,
    });
    expect(onWire.state).not.toHaveProperty("managedInstallState");
    expect(onWire.state).not.toHaveProperty("versionVisibility");
    expect(onWire.state).not.toHaveProperty("advisory");
  });
});

describe("terminalLogin login capability", () => {
  const capabilityWithTerminalLogin = {
    oauthArgs: ["login"],
    token: null,
    codePaste: null,
    terminalLogin: {},
  };

  it("the live capability keeps terminalLogin", () => {
    const parsed = providerLoginCapabilitySchema.parse(
      capabilityWithTerminalLogin,
    );
    expect(Object.keys(parsed)).toContain("terminalLogin");
    expect(parsed.terminalLogin).toEqual({});
  });

  it("the frozen v4.0 capability strips terminalLogin", () => {
    const parsed = providerLoginCapabilitySchemaV40.parse(
      capabilityWithTerminalLogin,
    );
    expect(Object.keys(parsed)).not.toContain("terminalLogin");
  });

  it("the @2.1 mutation state echo strips terminalLogin", () => {
    const parsed = providerMutationCliStateSchemaV21.parse({
      ...providerState("copilot"),
      loginCapability: capabilityWithTerminalLogin,
    });
    expect(Object.keys(parsed.loginCapability ?? {})).not.toContain(
      "terminalLogin",
    );
  });

  it("the live providers.list response keeps terminalLogin", () => {
    const parsed = providersListResponseSchema.parse({
      providers: [
        {
          ...providerState("copilot"),
          loginCapability: capabilityWithTerminalLogin,
        },
      ],
    });
    expect(parsed.providers[0].loginCapability?.terminalLogin).toEqual({});
  });
});

describe("providers.startTerminalLogin is an additive optional method", () => {
  it("is registered, declares unsupported degradation, and stays out of the released floor", () => {
    // A new method NAME is handshake-fatal against a released peer, so it has
    // to ride the optional-capability channel exactly like
    // `providers.submitLoginCode` / `touchLogin` do.
    const entry = hostRpcRegistry["providers.startTerminalLogin"];
    expect(entry).toBeDefined();
    expect(entry.degrade).toEqual({ kind: "unsupported" });
    expect(RELEASED_FLOOR_METHOD_NAMES).not.toContain(
      "providers.startTerminalLogin",
    );
  });

  it("requires an epic-scoped request and answers with the session it created", () => {
    expect(
      providersStartTerminalLoginRequestSchema.safeParse({
        providerId: "copilot",
        epicId: "epic-1",
        cols: 120,
        rows: 40,
      }).success,
    ).toBe(true);
    // No epic means no terminal surface to render the session in.
    expect(
      providersStartTerminalLoginRequestSchema.safeParse({
        providerId: "copilot",
        epicId: "",
        cols: 120,
        rows: 40,
      }).success,
    ).toBe(false);
    const response = providersStartTerminalLoginResponseSchema.parse({
      sessionId: "sess-2",
      replacedSessionId: "sess-1",
    });
    expect(response.replacedSessionId).toBe("sess-1");
    expect(
      providersStartTerminalLoginResponseSchema.parse({
        sessionId: "sess-1",
        replacedSessionId: null,
      }).replacedSessionId,
    ).toBeNull();
  });
});

describe("providers.startTerminalLogin gained a scope-based v2.0", () => {
  it("the frozen v1.0 request still rejects an empty epicId and does not accept scope", () => {
    expect(
      providersStartTerminalLoginRequestSchema.safeParse({
        providerId: "copilot",
        epicId: "",
        cols: 120,
        rows: 40,
      }).success,
    ).toBe(false);
    // scope is not part of the frozen v1.0 shape - a v2.0-shaped payload with
    // no epicId fails the v1.0 parse.
    expect(
      providersStartTerminalLoginRequestSchema.safeParse({
        providerId: "copilot",
        scope: { kind: "epic", epicId: "epic-1" },
        cols: 120,
        rows: 40,
      }).success,
    ).toBe(false);
  });

  it("the v2.0 request accepts both scope kinds and rejects a bare epicId", () => {
    expect(
      providersStartTerminalLoginRequestSchemaV20.safeParse({
        providerId: "copilot",
        scope: { kind: "epic", epicId: "epic-1" },
        cols: 120,
        rows: 40,
      }).success,
    ).toBe(true);
    expect(
      providersStartTerminalLoginRequestSchemaV20.safeParse({
        providerId: "copilot",
        scope: { kind: "independent" },
        cols: 120,
        rows: 40,
      }).success,
    ).toBe(true);
    expect(
      providersStartTerminalLoginRequestSchemaV20.safeParse({
        providerId: "copilot",
        epicId: "epic-1",
        cols: 120,
        rows: 40,
      }).success,
    ).toBe(false);
  });

  it("the v1.0 -> v2.0 upgrade folds epicId into an epic scope and leaves the response untouched", () => {
    const upgraded = providersStartTerminalLoginUpgradeV10ToV20.upgradeRequest({
      providerId: "copilot",
      epicId: "epic-1",
      cols: 120,
      rows: 40,
    });
    expect(upgraded).toEqual({
      providerId: "copilot",
      scope: { kind: "epic", epicId: "epic-1" },
      cols: 120,
      rows: 40,
    });
    const response = {
      sessionId: "sess-2",
      replacedSessionId: "sess-1",
    };
    expect(
      providersStartTerminalLoginUpgradeV10ToV20.upgradeResponse(response),
    ).toEqual(response);
  });

  it("the v2.0 -> v1.0 downgrade folds an epic scope back to epicId and refuses an independent scope", () => {
    const downgraded =
      providersStartTerminalLoginDowngradeV20ToV10.downgradeRequest({
        providerId: "copilot",
        scope: { kind: "epic", epicId: "epic-1" },
        cols: 120,
        rows: 40,
      });
    expect(downgraded).toEqual({
      ok: true,
      value: {
        providerId: "copilot",
        epicId: "epic-1",
        cols: 120,
        rows: 40,
      },
    });

    const refused =
      providersStartTerminalLoginDowngradeV20ToV10.downgradeRequest({
        providerId: "copilot",
        scope: { kind: "independent" },
        cols: 120,
        rows: 40,
      });
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.error.code).toBe("DOWNGRADE_UNSUPPORTED");
  });

  it("round-trips through the traversal helpers used by a real handshake", () => {
    const registry = hostRpcRegistry["providers.startTerminalLogin"];
    const upgraded = upgradeRequestToVersion(
      registry,
      { major: 1, minor: 0 },
      { major: 2, minor: 0 },
      { providerId: "copilot", epicId: "epic-1", cols: 120, rows: 40 },
    );
    expect(upgraded).toEqual({
      providerId: "copilot",
      scope: { kind: "epic", epicId: "epic-1" },
      cols: 120,
      rows: 40,
    });

    const downgraded = downgradeRequestAcrossMajors(registry, 2, 1, {
      providerId: "copilot",
      scope: { kind: "epic", epicId: "epic-1" },
      cols: 120,
      rows: 40,
    });
    expect(downgraded).toEqual({
      ok: true,
      value: {
        providerId: "copilot",
        epicId: "epic-1",
        cols: 120,
        rows: 40,
      },
    });
  });

  it("the registry lists major 2 with latestMinor 0 and a downgrade path keyed 1", () => {
    const entry = hostRpcRegistry["providers.startTerminalLogin"];
    expect(entry[2].latestMinor).toBe(0);
    expect(entry[2].versions[0].upgradeFromPreviousVersion).toBe(
      providersStartTerminalLoginUpgradeV10ToV20,
    );
    expect(entry[2].downgradePathsFromLatest[1]).toBe(
      providersStartTerminalLoginDowngradeV20ToV10,
    );
    expect(entry.degrade).toEqual({ kind: "unsupported" });
  });
});
