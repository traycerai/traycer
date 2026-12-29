import { describe, expect, it } from "vitest";
import {
  downgradeRequestAcrossMajors,
  downgradeResponseAcrossMajors,
  upgradeResponseToVersion,
} from "@traycer/protocol/framework/versioned-rpc";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import {
  DEFAULT_PROVIDER_NATIVE_CAPABILITIES,
  downgradeProviderCliStateToV10,
  providerCliStateSchema,
  providerCliStateSchemaV10,
  providerCliStateSchemaV70Preimage,
  providerIdSchema,
  providerIdSchemaV70,
  providerLoginCapabilitySchemaV70,
  providerManagedInstallErrorReasonSchemaV70,
  providerManagedInstallStateSchemaV70Preimage,
  providersListRequestSchema,
  providersListRequestSchemaV1016,
  providersListRequestSchemaV1023,
  providersListRequestSchemaV1024,
  providersListRequestSchemaV70,
  providersListResponseSchema,
  providersListResponseSchemaV60,
  providersListResponseSchemaV70,
  providersListResponseSchemaV80,
  providersListResponseSchemaV90,
  providersListResponseSchemaV91,
  providersListResponseSchemaV92,
  providersListResponseSchemaV1023Preimage,
  providersListResponseSchemaV70Preimage,
} from "@traycer/protocol/host/provider-schemas";
import { toCanonicalJsonSchema } from "@traycer/protocol/framework/json-schema-fingerprint";

/**
 * Pins the frozen `providers.list` shapes around v7.0 - hand-copied off the
 * live schemas instead of aliased to them (see the freeze comment on
 * `providerCliStateBaseShapeV70Preimage` in `provider-schemas.ts`).
 *
 * `*V70Preimage` backs no contract, but remains part of the v6 -> v7 upgrade.
 * Bare `V70` exports are the released v7 contract; the live exports now back
 * v9.0 and may grow without widening v7.0.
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

// ── 1. Key-set pin, stated literally ────────────────────────────────────────
// Every array here is HAND-WRITTEN, not derived from the canonical schema's
// `.shape` - deriving it from the live schema is exactly the bug this freeze
// exists to catch, and a derived expectation would stay green through the
// leak it is supposed to detect.

const EXPECTED_PROVIDER_CLI_STATE_V70_KEYS = [
  "providerId",
  "enabled",
  "disabledBy",
  "selected",
  "candidates",
  "authPending",
  "checkedAt",
  "apiKey",
  "terminalAgentArgs",
  "envOverrides",
  "loginCapability",
  "availabilityPending",
  "profiles",
  "managedInstallState",
  "versionVisibility",
  "advisory",
  "cliBinaryResolved",
  "auth",
  "nativeCapabilities",
].sort();

const EXPECTED_PROVIDERS_LIST_REQUEST_V70_KEYS = [
  "forceAuthRefresh",
  "native",
].sort();

const EXPECTED_PROVIDERS_LIST_RESPONSE_V70_KEYS = [
  "providers",
  "native",
].sort();

// Hand-written, same discipline as the key-set arrays above and for the same
// reason: deriving this from `providerIdSchema.options` would stay green
// through a 20th id silently joining the frozen v7.0 enum - exactly the
// `omp`-on-v5.0 defect this whole freeze exists to stop from recurring.
const EXPECTED_PROVIDER_ID_V70_OPTIONS = [
  "claude-code",
  "codex",
  "opencode",
  "cursor",
  "traycer",
  "grok",
  "qwen",
  "kiro",
  "droid",
  "kimi",
  "copilot",
  "kilocode",
  "openrouter",
  "amp",
  "devin",
  "pi",
  "hermes",
  "omp",
  "huggingface",
].sort();

describe("providers.list@7.0 key-set pin (literal, not derived)", () => {
  it("providerCliStateSchemaV70Preimage has exactly these 19 keys", () => {
    expect(Object.keys(providerCliStateSchemaV70Preimage.shape).sort()).toEqual(
      EXPECTED_PROVIDER_CLI_STATE_V70_KEYS,
    );
  });

  it("providersListRequestSchemaV70 has exactly these keys", () => {
    expect(Object.keys(providersListRequestSchemaV70.shape).sort()).toEqual(
      EXPECTED_PROVIDERS_LIST_REQUEST_V70_KEYS,
    );
  });

  it("providersListResponseSchemaV70Preimage has exactly these keys", () => {
    expect(
      Object.keys(providersListResponseSchemaV70Preimage.shape).sort(),
    ).toEqual(EXPECTED_PROVIDERS_LIST_RESPONSE_V70_KEYS);
  });

  it("providerIdSchemaV70 has exactly these 19 ids", () => {
    expect([...providerIdSchemaV70.options].sort()).toEqual(
      EXPECTED_PROVIDER_ID_V70_OPTIONS,
    );
  });
});

// ── 2. the v7-era pins are distinct objects from the canonical schema ───────

describe("the v7-era schemas are distinct objects from the canonical live ones", () => {
  it("providersListRequestSchemaV70 / ResponseSchemaV70 are not the canonical exports", () => {
    expect(providersListRequestSchemaV70).not.toBe(providersListRequestSchema);
    expect(providersListResponseSchemaV70).not.toBe(
      providersListResponseSchema,
    );
  });

  it("the head minor names the canonical response; every line below it is frozen", () => {
    // This assertion has now flipped six times, and the flips ARE the
    // judgement the freeze rule exists to force. While an unreleased v8.0 sat
    // above v7.0, v7.0 was pinned; collapsing that major made v7.0 the head and
    // it tracked live again; opening a v7.1 for the auth-aware enablement
    // fields pinned v7.0 to the REAL freeze
    // (`providersListResponseSchemaV70`); removing those two fields removed
    // that minor with them - they were its entire delta - so v7.0 was once
    // again the only frozen line under a real v8.0; and now `cli-v1.3.0` /
    // `host-v1.3.0` shipped that v8.0 from a branch cut before Antigravity
    // landed on `main`, so v8.0 is frozen too (at
    // `providersListResponseSchemaV80`) and v9.0 is the new head.
    //
    // The v7.0 PIN survived all five flips, which is the point: what freezes a
    // line is another line opening above it, not which one. v9.0 is above both
    // 7.0 and 8.0 now, and neither may drift back onto live just because the
    // line immediately above it went away or was itself frozen in turn.
    //
    // The FIFTH flip opened `9.1` to publish the per-provider `autoJudge`, so
    // 9.0 is frozen too and the head is no longer minor 0. That is why the head
    // is now read through `latestMinor` instead of a hard-coded `versions[0]`:
    // the assertion is about the HEAD naming live, and spelling the head as a
    // literal made this test fail on a bookkeeping detail every single time the
    // thing it actually guards behaved correctly.
    //
    // "A line that has STOPPED being the head still points at live" is the
    // defect being guarded, so both halves are asserted: the head names live,
    // and every line below it does not.
    // `commandcode` opened major 10 over the frozen 9.2 (the 1.5.0 head), so
    // the head is now major 10 and EVERY 9.x line is frozen below it.
    const majorNine = hostRpcRegistry["providers.list"][9];
    const majorTen = hostRpcRegistry["providers.list"][10];
    const v70 = hostRpcRegistry["providers.list"][7].versions[0].contract;
    const v80 = hostRpcRegistry["providers.list"][8].versions[0].contract;
    const v90 = majorNine.versions[0].contract;
    const v91 = majorNine.versions[1].contract;
    const v92 = majorNine.versions[majorNine.latestMinor].contract;
    const v1016 = majorTen.versions[16].contract;
    const v1017 = majorTen.versions[17].contract;
    const v1018 = majorTen.versions[18].contract;
    const v1019 = majorTen.versions[19].contract;
    const v1023 = majorTen.versions[23].contract;
    const head = majorTen.versions[majorTen.latestMinor].contract;

    // The head names live, whichever minor the head happens to be.
    expect(head.responseSchema).toBe(providersListResponseSchema);
    // ...and nothing below it does, on any major. 9.1 is listed explicitly
    // because it is the line this guard was written too late for: it held the
    // head row while pointing at live, two login-capability markers were added
    // to it after it had shipped, and nothing here objected. Re-pointing it at
    // live is exactly that regression, so it must fail rather than pass.
    expect(v92.responseSchema).toBe(providersListResponseSchemaV92);
    expect(v92.responseSchema).not.toBe(providersListResponseSchema);
    expect(v91.responseSchema).toBe(providersListResponseSchemaV91);
    expect(v91.responseSchema).not.toBe(providersListResponseSchema);
    expect(v90.responseSchema).toBe(providersListResponseSchemaV90);
    expect(v90.responseSchema).not.toBe(providersListResponseSchema);
    expect(v80.responseSchema).toBe(providersListResponseSchemaV80);
    expect(v80.responseSchema).not.toBe(providersListResponseSchema);
    expect(v70.responseSchema).toBe(providersListResponseSchemaV70);
    expect(v70.responseSchema).not.toBe(providersListResponseSchema);
    expect(v70.responseSchema).not.toBe(providersListResponseSchemaV70Preimage);
    // Major 7 has exactly ONE minor again. Asserted directly so a future
    // reader cannot mistake the single-entry table above for an oversight,
    // and so re-opening a 7.1 has to come here and say why.
    expect(hostRpcRegistry["providers.list"][7].latestMinor).toBe(0);
    expect(Object.keys(hostRpcRegistry["providers.list"][7].versions)).toEqual([
      "0",
    ]);
    // Major 8 is frozen behind the same shape - exactly one minor, same
    // reasoning, so a future 8.1 has to come here and say why too.
    expect(hostRpcRegistry["providers.list"][8].latestMinor).toBe(0);
    expect(Object.keys(hostRpcRegistry["providers.list"][8].versions)).toEqual([
      "0",
    ]);
    // Lines 10.16 through 10.19 retain the 10.16 request; 10.20 adds
    // `expectedEnvironmentId`, which remains the 10.22 request shape. 10.23
    // opens the optional provider filter; 10.24 adds a waiting profile ID.
    expect(v70.requestSchema).toBe(providersListRequestSchema);
    expect(v80.requestSchema).toBe(providersListRequestSchema);
    expect(v90.requestSchema).toBe(providersListRequestSchema);
    expect(v92.requestSchema).toBe(providersListRequestSchema);
    expect(v1016.requestSchema).toBe(providersListRequestSchemaV1016);
    expect(v1017.requestSchema).toBe(providersListRequestSchemaV1016);
    expect(v1018.requestSchema).toBe(providersListRequestSchemaV1016);
    expect(v1019.requestSchema).toBe(providersListRequestSchemaV1016);
    expect(v1023.requestSchema).toBe(providersListRequestSchemaV1023);
    expect(v1023.responseSchema).toBe(providersListResponseSchemaV1023Preimage);
    expect(majorTen.versions[24].contract.requestSchema).toBe(
      providersListRequestSchemaV1024,
    );
    expect(
      majorTen.versions[23].contract.requestSchema.parse({
        native: null,
        onlyProvider: "codex",
      }),
    ).toEqual({ native: null, onlyProvider: "codex" });
    expect(
      majorTen.versions[22].contract.requestSchema.parse({
        native: null,
        onlyProvider: "codex",
      }),
    ).toEqual({ native: null });
    expect(providersListRequestSchemaV1023.parse({ native: null })).toEqual({
      native: null,
    });
    expect(
      providersListRequestSchemaV1024.parse({
        native: null,
        onlyProvider: "codex",
        waitingProfileId: "profile-1",
      }),
    ).toEqual({
      native: null,
      onlyProvider: "codex",
      waitingProfileId: "profile-1",
    });
    expect(v70.requestSchema).not.toBe(providersListRequestSchemaV70);
  });

  it("providerIdSchemaV70 includes huggingface, the newest id major 7 can carry", () => {
    expect(providerIdSchemaV70.options).toContain("huggingface");
  });

  // The LIVE side had no guard. `EXPECTED_PROVIDER_ID_V70_OPTIONS` pins the
  // frozen enum, so a stray id joining THAT is caught - but a 20th id joining
  // the live enum failed nothing, and the v7-era reparse simply drops the row,
  // so a provider disappears from anything reading through this shape with no
  // signal anywhere.
  //
  // Dropping may well be the right answer for a provider a v7.0 client cannot
  // represent. The point is that it must be a DECISION. Adding a harness now
  // fails here until someone states, in this file, which side the new id
  // belongs on.
  it("every live provider id is either in the v7.0 set or a stated post-v7.0 id", () => {
    // THE STATED DECISION, which is what this test is for. `reasonix` is the
    // first id added since the v1.2.0 tags shipped `providers.list@7.0`, and it
    // belongs on the LIVE side only: a major-7 caller cannot represent it, so
    // `providersListDowngradeV8ToV7` filters its row out and that caller simply
    // does not see the provider. Dropping is the right answer here - the
    // alternative, letting the id ride a released line, is the omp/huggingface
    // incident - but it has to be a decision recorded here, not a diff nobody
    // read.
    //
    // `antigravity` is the second such id and takes the same side for the same
    // reason: v7.0 is still released, so nothing about a later addition makes
    // it representable there.
    //
    // Add the next id to this list at the same time you add it to
    // `providerIdSchema`, and only after deciding it cannot ride major 7.
    //
    // `commandcode` is the third, and the first after the 1.5.0 cut: it opened
    // `providers.list` 10.0 over a frozen 9.2.
    const POST_V70_PROVIDER_IDS = [
      "reasonix",
      "antigravity",
      "commandcode",
    ] as const;
    expect([...providerIdSchema.options].sort()).toEqual(
      [...providerIdSchemaV70.options, ...POST_V70_PROVIDER_IDS].sort(),
    );
    for (const id of POST_V70_PROVIDER_IDS) {
      expect(providerIdSchemaV70.options).not.toContain(id);
    }
  });
});

// The version-manager fields ride the LIVE schema, which `providers.list@7.0`
// now binds directly - the release collapsed the unreleased v8.0 that used to
// carry them into v7.0. `providerCliStateSchemaV70Preimage` survives as the
// PRE-IMAGE that the v6 -> v7 bridge and the compat suites parse through, not
// as the v7.0 wire. These tests keep that contrast real: the same payload is
// accepted by the live schema and loses the fields only when decoded through
// the pre-image.
describe("the v7.0 pin does not track the live shape forward", () => {
  it("drops the live provider-row fields (packId, managedVersions, nextRunBinary)", () => {
    const liveShapedRow = {
      ...providerState("claude-code"),
      profiles: [],
      packId: "pack-claude-code",
      managedVersions: {
        autoDownload: true,
        pinnedVersion: null,
        updateAvailable: null,
        sharedWithProviders: ["codex"],
        totalSizeBytes: null,
        available: [
          {
            version: "1.2.3",
            sizeBytes: null,
            certification: "uncertified",
            recommended: true,
            current: true,
            installState: { status: "installed" },
          },
        ],
      },
      nextRunBinary: {
        kind: "managed",
        path: "/managed/claude-code/1.2.3/bin",
        version: "1.2.3",
      },
    };
    expect(providerCliStateSchema.parse(liveShapedRow)).toMatchObject({
      packId: "pack-claude-code",
      managedVersions: { sharedWithProviders: ["codex"] },
      nextRunBinary: {
        path: "/managed/claude-code/1.2.3/bin",
        version: "1.2.3",
      },
    });
    const parsed = providerCliStateSchemaV70Preimage.parse(liveShapedRow);
    expect(parsed).not.toHaveProperty("packId");
    expect(parsed).not.toHaveProperty("managedVersions");
    expect(parsed).not.toHaveProperty("nextRunBinary");
  });

  it("drops the live `version` addition to managedInstallState's downloading/installed arms", () => {
    const liveShapedRow = {
      ...providerState("codex"),
      profiles: [],
      managedInstallState: { status: "installed", version: "1.2.3" },
    };
    const parsed = providerCliStateSchemaV70Preimage.parse(liveShapedRow);
    expect(parsed.managedInstallState).toEqual({ status: "installed" });
    expect(parsed.managedInstallState).not.toHaveProperty("version");

    const downloadingRow = {
      ...providerState("codex"),
      profiles: [],
      managedInstallState: {
        status: "downloading",
        percent: 50,
        version: "1.2.3",
      },
    };
    const parsedDownloading =
      providerCliStateSchemaV70Preimage.parse(downloadingRow);
    expect(parsedDownloading.managedInstallState).toEqual({
      status: "downloading",
      percent: 50,
    });
  });
});

// ── 3. The freeze is behaviour-preserving ───────────────────────────────────

const FULLY_POPULATED_PROFILE = {
  profileId: "profile-1",
  kind: "managed" as const,
  authType: "oauth" as const,
  label: "Work",
  auth: {
    status: "authenticated" as const,
    badgeText: "OK",
    label: "Signed in",
    detail: null,
  },
  identity: { email: "a@example.com", tier: "pro", accountUuid: "uuid-1" },
  usageUpdatedAt: 1_700_000_000_000,
  rateLimitStatus: "near_limit" as const,
  rateLimitLimitedScopes: [
    { family: "sonnet", severity: "near_limit" as const },
  ],
  duplicateOfProfileId: "profile-0",
  ambientDriftNotice: {
    previousEmail: "old@example.com",
    changedAt: 1_699_999_999_999,
  },
  accentColor: "#ef4444" as const,
  reusedTombstone: { label: "Old", accentColor: "#f97316" as const },
};

function fullyPopulatedProviderState(providerId: string) {
  return {
    providerId,
    enabled: true,
    disabledBy: { userId: "u1", handle: "hardik", at: 1_700_000_000_000 },
    selected: { kind: "custom" as const, path: "/usr/local/bin/foo" },
    candidates: [
      {
        kind: "bundled" as const,
        path: "/bundled/foo",
        version: "1.0.0",
        available: true,
        versionPending: false,
      },
      {
        kind: "path" as const,
        path: "/usr/bin/foo",
        version: null,
        available: false,
        versionPending: true,
      },
    ],
    authPending: false,
    checkedAt: 1_700_000_000_000,
    apiKey: { supported: true, configured: true, source: "stored" as const },
    terminalAgentArgs: "--verbose",
    envOverrides: [
      { key: "FOO", value: "bar" },
      { key: "BAZ", value: null },
    ],
    loginCapability: {
      oauthArgs: ["login"],
      token: { vars: ["API_KEY"] },
      codePaste: {},
      terminalLogin: {},
    },
    availabilityPending: false,
    profiles: [FULLY_POPULATED_PROFILE],
    managedInstallState: {
      status: "error" as const,
      reason: "network" as const,
      message: "registry unreachable",
      retryAtMs: 1_700_000_000_000,
    },
    versionVisibility: { differingSessionCount: 2 },
    advisory: { kind: "yank-rollback" as const, detail: "channel yanked" },
    cliBinaryResolved: true,
    auth: {
      status: "authenticated" as const,
      badgeText: "Signed in",
      label: "Provider label",
      detail: null,
    },
    nativeCapabilities: DEFAULT_PROVIDER_NATIVE_CAPABILITIES,
  };
}

const NATIVE_RESULT_SAMPLE = {
  ok: true as const,
  kind: "skills" as const,
  skills: [],
};

describe("v7.0 is behaviour-preserving for what it already serializes", () => {
  it("round-trips a fully-populated ProviderCliState (every optional present) with no loss, huggingface included", () => {
    const canonical = providerCliStateSchema.parse(
      fullyPopulatedProviderState("huggingface"),
    );
    const viaLive = providersListResponseSchema.parse({
      providers: [canonical],
      native: NATIVE_RESULT_SAMPLE,
    });
    const viaFrozen = providersListResponseSchemaV70Preimage.parse({
      providers: [canonical],
      native: NATIVE_RESULT_SAMPLE,
    });
    // The frozen parse may introduce exactly three differences, each because
    // the live shape grew a key AFTER v7.0 froze. They are enumerated rather
    // than waved at, because the whole value of this test is that anything
    // NOT on this list is a leak of a post-v7.0 field into a frozen line:
    //
    //   1. `modelProviders` on nativeCapabilities - predates the descriptor.
    //   2. `enabled` on a profile.
    //   3. `remoteSafe` and `selfOpensBrowser` on the login capability - the
    //      two markers this initiative added. `providerLoginCapabilitySchemaV70`
    //      is pinned at four keys and must keep stripping both.
    //
    // Item 3 is the one to be careful with: the correct behaviour is that the
    // frozen parse DROPS these, so the assertion strips them from the live
    // side rather than expecting them on the frozen one.
    const { modelProviders: _modelProviders, ...liveCapabilities } =
      viaLive.providers[0].nativeCapabilities;
    const { enabled: _enabled, ...liveProfile } =
      viaLive.providers[0].profiles[0];
    const liveLoginCapability = viaLive.providers[0].loginCapability;
    if (liveLoginCapability === null) {
      throw new Error(
        "fullyPopulatedProviderState must populate loginCapability - a null " +
          "here would make the capability half of this pin vacuous",
      );
    }
    const {
      remoteSafe: _remoteSafe,
      selfOpensBrowser: _selfOpensBrowser,
      ...frozenShapedLoginCapability
    } = liveLoginCapability;
    expect(viaFrozen).toEqual({
      ...viaLive,
      providers: [
        {
          ...viaLive.providers[0],
          profiles: [liveProfile],
          nativeCapabilities: liveCapabilities,
          loginCapability: frozenShapedLoginCapability,
        },
      ],
    });
    expect(viaFrozen.providers[0].providerId).toBe("huggingface");
    expect(viaFrozen.providers[0].loginCapability?.terminalLogin).toEqual({});
    expect(viaFrozen.providers[0].managedInstallState).toEqual({
      status: "error",
      reason: "network",
      message: "registry unreachable",
      retryAtMs: 1_700_000_000_000,
    });
    expect(viaFrozen.providers[0].profiles).toEqual([FULLY_POPULATED_PROFILE]);
    expect(viaFrozen.native).toEqual(NATIVE_RESULT_SAMPLE);
  });

  it("the request round-trips identically through the canonical and frozen v7.0 schemas", () => {
    const raw = {
      forceAuthRefresh: true,
      native: {
        kind: "skills" as const,
        providerId: "claude-code" as const,
        scope: "global" as const,
        workspaceRoot: null,
      },
    };
    expect(providersListRequestSchemaV70.parse(raw)).toEqual(
      providersListRequestSchema.parse(raw),
    );
  });

  // The round-trip above drives ONE sample value, which an added optional field
  // would slip straight past. This compares the schemas themselves, and it is
  // what keeps the bare `V70` name honest: v7.0 binds the LIVE request, so the
  // day a field is added there the frozen copy stops being the v7.0 wire - the
  // exact drift the response side had to be renamed out of. Red here means
  // "update the copy, or rename it `Preimage` like the response", never
  // "regenerate to green".
  it("the frozen v7.0 request is still exactly the live request", () => {
    expect(
      toCanonicalJsonSchema(providersListRequestSchemaV70, {
        unrepresentable: "any",
      }),
    ).toEqual(
      toCanonicalJsonSchema(providersListRequestSchema, {
        unrepresentable: "any",
      }),
    );
  });
});

// ── 4. Downgrade bridges still work unchanged ───────────────────────────────

describe("downgrade bridges v7.0 -> v6.0..v1.0 still work through the real registry", () => {
  const state = providerCliStateSchema.parse(providerState("claude-code"));

  it.each([6, 5, 4, 3, 2, 1] as const)(
    "response downgrades to v%i.0 without failing",
    (target) => {
      const downgraded = downgradeResponseAcrossMajors(
        hostRpcRegistry["providers.list"],
        10,
        target,
        providersListResponseSchema.parse({
          providers: [state],
          native: null,
        }),
      );
      expect(downgraded.ok).toBe(true);
    },
  );

  it.each([6, 5, 4, 3, 2, 1] as const)(
    "request downgrades to v%i.0, stripping native (only v7.0 models it)",
    (target) => {
      const canonical = providersListRequestSchemaV70.parse({
        forceAuthRefresh: true,
        native: null,
      });
      const downgraded = downgradeRequestAcrossMajors(
        hostRpcRegistry["providers.list"],
        8,
        target,
        canonical,
      );
      expect(downgraded.ok).toBe(true);
      if (!downgraded.ok) return;
      expect(downgraded.value).not.toHaveProperty("native");
    },
  );

  it("huggingface never survives a downgrade past v6.0 (frozen enum boundary)", () => {
    const huggingfaceState = providerCliStateSchema.parse(
      providerState("huggingface"),
    );
    for (const target of [6, 5, 4, 3, 2, 1] as const) {
      const downgraded = downgradeResponseAcrossMajors(
        hostRpcRegistry["providers.list"],
        10,
        target,
        providersListResponseSchema.parse({
          providers: [huggingfaceState],
          native: null,
        }),
      );
      expect(downgraded.ok).toBe(true);
      if (!downgraded.ok) continue;
      expect(downgraded.value.providers).toHaveLength(0);
    }
  });
});

// The new adjacent hop, one level up from the block above: v8.0 is
// `cli-v1.3.0` / `host-v1.3.0`'s frozen line, bound at the twenty provider ids
// that predate Antigravity. A v9.0 (head) response carrying an Antigravity
// row must not reach a v8.0 caller - same frozen-enum-boundary shape as
// huggingface at v6.0 above, one hop closer to head - and what survives the
// strip must still be a valid frozen v8.0 wire.
describe("downgrade bridge v9.0 -> v8.0 works through the real registry", () => {
  it("antigravity never survives a downgrade past v8.0 (frozen enum boundary)", () => {
    const antigravityState = providerCliStateSchema.parse(
      providerState("antigravity"),
    );
    const downgraded = downgradeResponseAcrossMajors(
      hostRpcRegistry["providers.list"],
      10,
      8,
      providersListResponseSchema.parse({
        providers: [antigravityState],
        native: null,
      }),
    );
    expect(downgraded.ok).toBe(true);
    if (!downgraded.ok) return;
    expect(downgraded.value.providers).toHaveLength(0);
    expect(
      providersListResponseSchemaV80.safeParse(downgraded.value).success,
    ).toBe(true);
  });
});

describe("upgrade bridge v6.0 -> v7.0 still fills native / registry fields / terminalLogin", () => {
  it("fills honest defaults for an old v6.0 caller, and the fill validates against the frozen v7.0 schema", () => {
    const upgraded = upgradeResponseToVersion(
      hostRpcRegistry["providers.list"],
      { major: 6, minor: 0 },
      { major: 7, minor: 0 },
      providersListResponseSchemaV60.parse({
        providers: [providerState("copilot")],
      }),
    );
    expect(upgraded.native).toBeNull();
    expect(upgraded.providers[0].managedInstallState).toBeNull();
    expect(upgraded.providers[0].versionVisibility).toBeNull();
    expect(upgraded.providers[0].advisory).toBeNull();
    expect(upgraded.providers[0].loginCapability).toBeNull();
    // The more precise assertion the freeze enables: the upgraded payload is
    // a valid v7.0 wire, not just a valid canonical one.
    expect(() =>
      providersListResponseSchemaV70Preimage.parse(upgraded),
    ).not.toThrow();
  });
});

// ── 5. The sub-schema pins bite ─────────────────────────────────────────────

// Titled carefully: the LIVE union rejects these same inputs today too (it
// doesn't model a "paused" arm or an unmodelled reason either), so this is
// not yet a contrast test - it's a pin. The job these tests do is keep
// REJECTING them after the live union starts accepting them (a `paused` arm,
// a new reason), which the analogous "growth" tests above (packId,
// managedVersions, version) demonstrate concretely for the sibling schemas.
describe("providerManagedInstallStateSchemaV70Preimage pins the v7.0 arm and reason sets", () => {
  it("rejects a fifth status arm", () => {
    expect(
      providerManagedInstallStateSchemaV70Preimage.safeParse({
        status: "paused",
      }).success,
    ).toBe(false);
  });

  it("rejects an unmodeled error reason", () => {
    expect(
      providerManagedInstallStateSchemaV70Preimage.safeParse({
        status: "error",
        reason: "some-future-reason",
        message: "boom",
        retryAtMs: null,
      }).success,
    ).toBe(false);
  });

  // Hand-written, same discipline as EXPECTED_PROVIDER_ID_V70_OPTIONS and for
  // the same reason: the acceptance loop below iterates `.options`, so it is
  // derived. A ninth reason silently joining the FROZEN enum keeps that loop
  // green and keeps every key-set test in this file green, and the only other
  // guard is the regenerable JSON-Schema fixture. The consequence of a leak is
  // named in `provider-schemas.ts`: a v7.0 peer `.catch(null)`s the whole
  // `managedInstallState`, so a stuck install renders as a row with no
  // message at all.
  it("pins the eight frozen reasons literally", () => {
    expect(
      [...providerManagedInstallErrorReasonSchemaV70.options].sort(),
    ).toEqual(
      [
        "disk-full",
        "live-owner-stalled",
        "local-storage-mismatch",
        "network",
        "trust-unavailable",
        "unknown",
        "unrepairable",
        "verification",
      ].sort(),
    );
  });

  it("still accepts every reason it does model", () => {
    for (const reason of providerManagedInstallErrorReasonSchemaV70.options) {
      expect(
        providerManagedInstallStateSchemaV70Preimage.safeParse({
          status: "error",
          reason,
          message: "boom",
          retryAtMs: null,
        }).success,
      ).toBe(true);
    }
  });
});

// Same caveat as the managedInstallState pin above: `biometric` isn't
// modelled by the LIVE capability schema either, so this pins the v7.0 key
// set rather than contrasting it against a live schema that currently
// accepts more.
//
// The real fifth field has since landed - `remoteSafe`, the marker that says a
// headless login needs no loopback callback on the host - and the two-directional
// contrast this comment was waiting for lives in
// `provider-login-remote-safe-marker.test.ts`, which asserts both that the live
// capability keeps it and that this frozen copy strips it. `biometric` stays
// here on its own merit: it pins the KEY SET against any unknown key, which no
// test written around one real field can do.
describe("providerLoginCapabilitySchemaV70 pins its four-key capability set", () => {
  it("strips an unmodeled capability key on parse instead of carrying it through", () => {
    const parsed = providerLoginCapabilitySchemaV70.parse({
      oauthArgs: ["login"],
      token: null,
      codePaste: null,
      terminalLogin: null,
      biometric: {},
    });
    expect(parsed).not.toHaveProperty("biometric");
    expect(Object.keys(parsed).sort()).toEqual(
      ["codePaste", "oauthArgs", "terminalLogin", "token"].sort(),
    );
  });
});

// The v1.0 downgrade's strip list is hand-written, and the function's own
// comment predicts what one forgotten entry does: the strict v1.0 parse
// rejects the row, the caller filters it out, and the provider does not lose a
// field - it DISAPPEARS for that client.
//
// That prediction has now come true twice. The (since removed) auth-aware
// `enablementMode` / `enablementSource` pair was the first. `autoJudge` was the
// second: it landed with the `auto` permission mode, was never added to the
// destructure, and is `.optional()` - so the key is only on a row once a user
// actually picks a judge, and a default install never reproduces it.
//
// Both times the guard was a fixture hand-written for one named field, which is
// precisely why the second walked past: a per-field fixture only tests the field
// its author had in mind. This derives the obligation from the two SCHEMAS'
// key sets, so the NEXT field is caught by construction rather than by whoever
// next reads the comment.
// WHY THIS DERIVES when the key-set pins at the top of this file are
// emphatically hand-written: they are pinning a FROZEN shape, where deriving
// from the live schema would track the very drift they exist to detect. This
// asserts a RELATIONSHIP between two schemas - "everything live has and v1.0
// does not must be stripped" - and that obligation genuinely IS whatever the
// schemas say, on any given day. Hand-listing it here would reproduce the
// maintained-list failure twice over: once in the destructure, once in the test
// meant to guard it. Do not "fix" this to match the pins above.
describe("downgradeProviderCliStateToV10 strips every later-than-v1.0 field", () => {
  const laterThanV10 = Object.keys(providerCliStateSchema.shape).filter(
    (key) => !(key in providerCliStateSchemaV10.shape),
  );

  // A row carrying every field the live shape has and v1.0 does not. Kept
  // local rather than folded into `fullyPopulatedProviderState`, because that
  // fixture is shared with the v7.0 round-trip pin above and a new field there
  // becomes a new delta the pin has to except.
  const everyLaterFieldPresent = () =>
    providerCliStateSchema.parse({
      ...fullyPopulatedProviderState("claude-code"),
      packId: "pack-claude-code",
      managedVersions: {
        autoDownload: true,
        pinnedVersion: null,
        updateAvailable: null,
        sharedWithProviders: ["codex"],
        totalSizeBytes: null,
        available: [],
      },
      managedVersionsUnavailable: { reason: "network" },
      nextRunBinary: {
        kind: "managed",
        path: "/managed/claude-code/1.2.3/bin",
        version: "1.2.3",
      },
      cliBinaryResolved: false,
      antigravityCliPicker: true,
      antigravityCli: { path: "/usr/local/bin/agy", version: "1.5.31" },
      autoJudge: "traycer",
      nativeSubagents: true,
      managedLines: [
        {
          line: 1,
          candidate: {
            kind: "bundled",
            path: "",
            version: null,
            available: false,
            versionPending: false,
          },
          packId: null,
          managedInstallState: null,
          managedVersions: null,
          managedVersionsUnavailable: null,
        },
      ],
      macosRequirement: {
        runningMacos: "13.6",
        managed: { requiredMacos: "14.0" },
        launch: { requiredMacos: "14.0" },
        refusedVersions: [{ version: "2.0.0", requiredMacos: "15.0" }],
      },
      chatsFollow: true,
      nativeMemory: false,
      nativeMemorySupported: true,
      hiddenModelProviders: ["openrouter"],
      provenance: { enabled: "environment" },
    });

  it("has a non-empty obligation set, so nothing below can pass vacuously", () => {
    expect(laterThanV10.length).toBeGreaterThan(0);
  });

  it("the fixture carries every one of them - else the strip check is hollow", () => {
    // Fails BY NAME when a field is added to the live shape and not to the
    // fixture. Fix it here first; the next test then tells you whether the
    // destructure needs it too.
    const live = everyLaterFieldPresent();
    expect(laterThanV10.filter((key) => key in live).sort()).toEqual(
      [...laterThanV10].sort(),
    );
    // `macosRequirement` is `.catch(null)`: a malformed fixture value would
    // parse to a present-but-null key and keep the check above green while
    // proving nothing, so the populated object itself has to survive.
    expect(live.macosRequirement).toEqual({
      runningMacos: "13.6",
      managed: { requiredMacos: "14.0" },
      launch: { requiredMacos: "14.0" },
      refusedVersions: [{ version: "2.0.0", requiredMacos: "15.0" }],
    });
  });

  it("downgrades without vanishing, and none of them survive", () => {
    const downgraded = downgradeProviderCliStateToV10(everyLaterFieldPresent());
    // `null` IS the bug. It does not read as data loss at the call site - the
    // caller simply has one fewer provider.
    expect(downgraded).not.toBeNull();
    for (const key of laterThanV10) {
      expect(downgraded).not.toHaveProperty(key);
    }
    expect(providerCliStateSchemaV10.safeParse(downgraded).success).toBe(true);
  });
});
