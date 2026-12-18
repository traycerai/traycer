import { describe, expect, it } from "vitest";
import type { AnyVersionEntry } from "@traycer/protocol/framework/index";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import {
  providerCliStateSchema,
  providerManagedInstallStateSchema,
  providerManagedVersionsSchema,
  providerManagedVersionsUnavailableSchema,
  providerPackRefreshOutcomeSchema,
  providerPackVersionCertificationSchema,
  providerPackVersionInstallStateSchema,
  providerPackVersionSchema,
  providerPackVersionUnusableReasonSchema,
  providersInstallPackVersionRequestSchema,
  providersInstallPackVersionResponseSchema,
  providersListResponseSchema,
  providersRefreshPackDiscoveryRequestSchema,
  providersRefreshPackDiscoveryResponseSchema,
  providersRemovePackVersionRequestSchema,
  providersRemovePackVersionResponseSchema,
  providersSetPackPolicyRequestSchemaV11,
  providersSetPackPolicyResponseSchema,
  providersUsePackVersionRequestSchemaV12,
  providersUsePackVersionResponseSchema,
} from "@traycer/protocol/host/provider-schemas";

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
    profiles: [],
  };
}

const MANAGED_VERSIONS = {
  autoDownload: true,
  pinnedVersion: null,
  updateAvailable: null,
  sharedWithProviders: ["codex"],
  totalSizeBytes: null,
  available: [
    {
      version: "1.2.3",
      sizeBytes: null,
      certification: "uncertified" as const,
      recommended: true,
      current: true,
      installState: { status: "installed" as const },
    },
  ],
};

function versionManagerProviderState(providerId: string) {
  return {
    ...providerState(providerId),
    packId: "pack-shared",
    managedVersions: MANAGED_VERSIONS,
    nextRunBinary: {
      kind: "managed" as const,
      path: "/managed/pack-shared/1.2.3/bin",
      version: "1.2.3",
    },
    managedInstallState: {
      status: "installed" as const,
      version: "1.2.3",
    },
  };
}

describe("providers.list carries version-manager fields on the live line", () => {
  it("keeps every version-manager field and populated managed-install version on the live response", () => {
    const response = providersListResponseSchema.parse({
      providers: [versionManagerProviderState("claude-code")],
      native: null,
    });
    expect(response.providers[0]).toMatchObject({
      packId: "pack-shared",
      managedVersions: MANAGED_VERSIONS,
      nextRunBinary: {
        kind: "managed",
        path: "/managed/pack-shared/1.2.3/bin",
        version: "1.2.3",
      },
      managedInstallState: { status: "installed", version: "1.2.3" },
    });

    const downloading = providersListResponseSchema.parse({
      providers: [
        {
          ...versionManagerProviderState("codex"),
          managedInstallState: {
            status: "downloading" as const,
            percent: 50,
            version: "1.2.3",
          },
        },
      ],
      native: null,
    });
    expect(downloading.providers[0].managedInstallState).toHaveProperty(
      "version",
      "1.2.3",
    );
  });
});

describe("per-pack RPC contracts", () => {
  const contracts = [
    {
      method: "providers.installPackVersion",
      startMinor: 0,
      latestMinor: 0,
      requestSchema: providersInstallPackVersionRequestSchema,
      responseSchema: providersInstallPackVersionResponseSchema,
    },
    {
      method: "providers.removePackVersion",
      startMinor: 0,
      latestMinor: 0,
      requestSchema: providersRemovePackVersionRequestSchema,
      responseSchema: providersRemovePackVersionResponseSchema,
    },
    {
      method: "providers.usePackVersion",
      startMinor: 2,
      latestMinor: 2,
      requestSchema: providersUsePackVersionRequestSchemaV12,
      responseSchema: providersUsePackVersionResponseSchema,
    },
    {
      method: "providers.setPackPolicy",
      startMinor: 1,
      latestMinor: 1,
      requestSchema: providersSetPackPolicyRequestSchemaV11,
      responseSchema: providersSetPackPolicyResponseSchema,
    },
    {
      method: "providers.refreshPackDiscovery",
      startMinor: 0,
      latestMinor: 0,
      requestSchema: providersRefreshPackDiscoveryRequestSchema,
      responseSchema: providersRefreshPackDiscoveryResponseSchema,
    },
  ] as const;

  it("registers each pack RPC with unsupported degradation at its floor minor", () => {
    for (const expected of contracts) {
      const entry = hostRpcRegistry[expected.method];
      expect(entry).toBeDefined();
      expect(entry.degrade).toEqual({ kind: "unsupported" });
      expect(entry[1].latestMinor).toBe(expected.latestMinor);
      const versions: Readonly<Record<number, AnyVersionEntry>> =
        entry[1].versions;
      expect(Object.keys(versions)).toEqual([String(expected.startMinor)]);
      const floorEntry = versions[expected.startMinor];
      if (floorEntry === undefined) {
        throw new Error(
          `missing floor minor ${String(expected.startMinor)} on ${expected.method}`,
        );
      }
      const floorContract = floorEntry.contract;
      expect(floorContract.method).toBe(expected.method);
      expect(floorContract.schemaVersion).toEqual({
        major: 1,
        minor: expected.startMinor,
      });
      expect(floorContract.requestSchema).toBe(expected.requestSchema);
      expect(floorContract.responseSchema).toBe(expected.responseSchema);
    }
  });

  it("accepts valid requests/responses, rejects malformed payloads, and round-trips every typed error", () => {
    expect(
      providersInstallPackVersionRequestSchema.safeParse({
        packId: "pack-shared",
        version: "1.2.3",
      }).success,
    ).toBe(true);
    expect(
      providersInstallPackVersionRequestSchema.safeParse({
        packId: "",
        version: "1.2.3",
      }).success,
    ).toBe(false);
    expect(
      providersInstallPackVersionResponseSchema.safeParse({
        result: { ok: true, installState: { status: "installed" } },
      }).success,
    ).toBe(true);
    // All six, written out literally. The enum is one member per producer
    // outcome of `resolveUserPickedProviderPackTarget` (four arms fanning out
    // to six refusals; `pin-below-floor` left with the 2026-08-12 D1
    // revision), so a member silently disappearing here would leave the host
    // with a real refusal it cannot express and force a lossy "closest fit"
    // at the resolver - the collapse the enum's own comment exists to
    // prevent. Listed rather than derived from `.options` for the same
    // reason the v7.0 key-set pins are literal: a derived list stays green
    // through exactly the drift it is supposed to catch.
    for (const code of [
      "condemned",
      "unfetchable",
      "invalid-version",
      "below-security-floor",
      "host-ineligible",
      "yanked",
    ] as const) {
      const parsed = providersInstallPackVersionResponseSchema.parse({
        result: { ok: false, code, detail: "not available" },
      });
      expect(parsed.result).toEqual({
        ok: false,
        code,
        detail: "not available",
      });
    }
    // The enum is closed: a plausible-looking code the producer never emits
    // must not decode, or a typo'd resolver would ship a refusal no renderer
    // has copy for.
    expect(
      providersInstallPackVersionResponseSchema.safeParse({
        result: { ok: false, code: "ineligible", detail: null },
      }).success,
    ).toBe(false);

    expect(
      providersRemovePackVersionRequestSchema.safeParse({
        packId: "pack-shared",
        version: "1.2.3",
      }).success,
    ).toBe(true);
    expect(
      providersRemovePackVersionResponseSchema.safeParse({
        result: { ok: true },
      }).success,
    ).toBe(true);
    for (const code of [
      "is-current",
      "holder-reserved",
      "quarantine-reserved",
      "deferred-locked",
    ] as const) {
      const parsed = providersRemovePackVersionResponseSchema.parse({
        result: { ok: false, code, detail: null },
      });
      expect(parsed.result).toEqual({ ok: false, code, detail: null });
    }
    expect(
      providersRemovePackVersionResponseSchema.safeParse({
        result: { ok: false, code: "is-current" },
      }).success,
    ).toBe(false);

    expect(
      providersUsePackVersionRequestSchemaV12.safeParse({
        packId: "pack-shared",
        version: null,
        policy: null,
      }).success,
    ).toBe(true);
    expect(
      providersUsePackVersionResponseSchema.safeParse({
        result: { ok: true, pinnedVersion: null },
      }).success,
    ).toBe(true);
    for (const code of [
      "verification-failed",
      "below-security-floor",
      "host-ineligible",
    ] as const) {
      const parsed = providersUsePackVersionResponseSchema.parse({
        result: { ok: false, code, detail: "refused" },
      });
      expect(parsed.result).toEqual({ ok: false, code, detail: "refused" });
    }
    expect(
      providersUsePackVersionRequestSchemaV12.safeParse({
        packId: "pack-shared",
        version: 123,
        policy: null,
      }).success,
    ).toBe(false);

    expect(
      providersSetPackPolicyRequestSchemaV11.safeParse({
        packId: "pack-shared",
        autoDownload: false,
        policy: null,
      }).success,
    ).toBe(true);
    expect(
      providersSetPackPolicyResponseSchema.parse({ autoDownload: false }),
    ).toEqual({ autoDownload: false });
    expect(
      providersSetPackPolicyResponseSchema.safeParse({
        autoDownload: "no",
      }).success,
    ).toBe(false);
    expect(
      providersSetPackPolicyRequestSchemaV11.safeParse({
        packId: "pack-shared",
        autoDownload: "yes",
        policy: null,
      }).success,
    ).toBe(false);
  });

  // A separate `it` rather than folding into the block above: that one covers
  // the four store MUTATIONS as a set, and this method mutates nothing - it
  // runs the discovery poll, which reads a registry head. Keeping it apart
  // also gives a failure here better attribution than one more assertion
  // buried at the end of an already long test.
  it("accepts valid requests, rejects malformed payloads, and round-trips outcomes and refusals", () => {
    expect(
      providersRefreshPackDiscoveryRequestSchema.safeParse({
        packId: "pack-shared",
      }).success,
    ).toBe(true);
    expect(
      providersRefreshPackDiscoveryRequestSchema.safeParse({ packId: "" })
        .success,
    ).toBe(false);

    // All four, written out literally rather than derived from `.options`,
    // for the same reason the install-version refusal codes above are
    // literal: a derived list stays green through exactly the drift it is
    // meant to catch.
    for (const outcome of [
      "moved",
      "unchanged",
      "unreachable",
      "unusable",
    ] as const) {
      const parsed = providersRefreshPackDiscoveryResponseSchema.parse({
        result: { ok: true, outcome },
      });
      expect(parsed.result).toEqual({ ok: true, outcome });
    }

    // The enum is closed both ways. Each member has its own panel copy, and
    // `unpublished` was considered and deliberately folded into `unchanged`
    // (see the schema's doc comment), so a fifth member appearing here would
    // silently ship an outcome no renderer has copy for.
    expect(providerPackRefreshOutcomeSchema.options).toEqual([
      "moved",
      "unchanged",
      "unreachable",
      "unusable",
    ]);
    expect(
      providersRefreshPackDiscoveryResponseSchema.safeParse({
        result: { ok: true, outcome: "unpublished" },
      }).success,
    ).toBe(false);
    // `outcome` is what the whole call exists to deliver, so a success arm
    // without one must not decode - the mirror of the `detail` check below.
    expect(
      providersRefreshPackDiscoveryResponseSchema.safeParse({
        result: { ok: true },
      }).success,
    ).toBe(false);

    for (const [code, detail] of [
      ["discovery-unavailable", "no discovery ticker on this host"],
      ["pack-disabled", null],
    ] as const) {
      const parsed = providersRefreshPackDiscoveryResponseSchema.parse({
        result: { ok: false, code, detail },
      });
      expect(parsed.result).toEqual({ ok: false, code, detail });
    }

    // An unknown pack id throws host-side and is deliberately not a member of
    // this enum, so "pack-not-managed" is the realistic typo to guard - a
    // resolver that emitted it would ship a refusal this schema never models.
    expect(
      providersRefreshPackDiscoveryResponseSchema.safeParse({
        result: { ok: false, code: "pack-not-managed", detail: null },
      }).success,
    ).toBe(false);

    // `detail` is required-and-nullable, not optional - mirrors the
    // equivalent check on `providersRemovePackVersionResponseSchema` above.
    expect(
      providersRefreshPackDiscoveryResponseSchema.safeParse({
        result: { ok: false, code: "pack-disabled" },
      }).success,
    ).toBe(false);
  });
});

describe("provider-pack schema distinctions", () => {
  it("keeps uncertified distinct from yanked and eligible", () => {
    // The protocol keeps `uncertified` as a distinct value; collapsing it into
    // `yanked` or `eligible` would erase the distinction for consumers.
    for (const certification of [
      "eligible",
      "yanked",
      "uncertified",
    ] as const) {
      const parsed = providerPackVersionSchema.parse({
        version: "1.2.3",
        sizeBytes: null,
        certification,
        recommended: false,
        current: false,
        installState: { status: "installed" },
      });
      expect(parsed.certification).toBe(certification);
    }
    expect(providerPackVersionCertificationSchema.options).toContain(
      "uncertified",
    );
  });

  it("keeps unverified distinct from corrupt and both round-trip as unusable", () => {
    for (const reason of ["unverified", "corrupt"] as const) {
      const parsed = providerPackVersionInstallStateSchema.parse({
        status: "unusable",
        reason,
      });
      expect(parsed).toEqual({ status: "unusable", reason });
    }
    expect(providerPackVersionUnusableReasonSchema.options).toContain(
      "unverified",
    );
    expect(providerPackVersionUnusableReasonSchema.options).toContain(
      "corrupt",
    );
  });

  it("treats null download percent as a transient downloading state, not error", () => {
    const parsed = providerPackVersionInstallStateSchema.parse({
      status: "downloading",
      percent: null,
    });
    expect(parsed).toEqual({ status: "downloading", percent: null });
    expect(parsed.status).not.toBe("error");
    expect(
      providerManagedInstallStateSchema.parse({
        status: "downloading",
        percent: null,
        version: null,
      }),
    ).toEqual({ status: "downloading", percent: null, version: null });
  });

  it("accepts a null size tombstone and only the multi-version union has unusable", () => {
    expect(
      providerPackVersionSchema.parse({
        version: "1.2.3",
        sizeBytes: null,
        certification: "yanked",
        recommended: false,
        current: false,
        installState: { status: "absent" },
      }).sizeBytes,
    ).toBeNull();
    expect(
      providerPackVersionInstallStateSchema.safeParse({
        status: "unusable",
        reason: "corrupt",
      }).success,
    ).toBe(true);
    expect(
      providerManagedInstallStateSchema.safeParse({
        status: "unusable",
        reason: "corrupt",
      }).success,
    ).toBe(false);
  });

  it("degrades an unknown shared provider id to [] without dropping managedVersions or the row", () => {
    // `.catch([])` belongs on the array: without it, the nested failure would
    // trigger managedVersions' `.catch(null)` and erase the whole version panel.
    const managedVersions = providerManagedVersionsSchema.parse({
      ...MANAGED_VERSIONS,
      sharedWithProviders: ["provider-added-after-this-client"],
    });
    expect(managedVersions.sharedWithProviders).toEqual([]);
    const row = providerCliStateSchema.parse({
      ...versionManagerProviderState("claude-code"),
      managedVersions: {
        ...MANAGED_VERSIONS,
        sharedWithProviders: ["provider-added-after-this-client"],
      },
    });
    expect(row.managedVersions).not.toBeNull();
    expect(row.managedVersions?.sharedWithProviders).toEqual([]);
    expect(row.packId).toBe("pack-shared");
  });
});

describe("managedVersionsUnavailable: why the panel is absent", () => {
  it("accepts every reason the host can produce", () => {
    for (const reason of [
      "registry-unconfigured",
      "registry-unreachable",
      "registry-not-yet-checked",
      "install-manager-unavailable",
    ] as const) {
      expect(
        providerManagedVersionsUnavailableSchema.parse({ reason }),
      ).toEqual({ reason });
    }
  });

  it("rejects a reason outside the enum rather than inventing one", () => {
    expect(
      providerManagedVersionsUnavailableSchema.safeParse({
        reason: "something-new",
      }).success,
    ).toBe(false);
  });

  // The field-level `.catch(null)` must degrade only THIS field. A newer host
  // sending a reason this client does not know must not take the row - or the
  // version panel next to it - down with it.
  it("degrades an unknown reason to null without disturbing managedVersions", () => {
    const parsed = providerCliStateSchema.parse({
      ...versionManagerProviderState("claude-code"),
      managedVersions: MANAGED_VERSIONS,
      managedVersionsUnavailable: { reason: "reason-from-a-newer-host" },
    });
    expect(parsed.managedVersionsUnavailable).toBeNull();
    expect(parsed.managedVersions).not.toBeNull();
  });
});
