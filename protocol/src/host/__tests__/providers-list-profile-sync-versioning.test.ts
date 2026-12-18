import { describe, expect, it } from "vitest";
import {
  SERVES_EVERY_INSTALLED_MAJOR,
  splitConnectionManifest,
  validateVersionedRpcRegistry,
} from "@traycer/protocol/framework/index";
import { buildProtocolSurface } from "@traycer/protocol/framework/surface-build";
import { checkSurfaceCompatibility } from "@traycer/protocol/framework/surface-compat";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import { providerProfileSchema } from "@traycer/protocol/host/provider-schemas";
import { resolveUnavailableMethodDegrade } from "@traycer/protocol/host-transport/remote/unavailable-method-degrade";

const METHOD = "providers.answerProfileName";
const listRegistry = hostRpcRegistry["providers.list"];
const listLine = listRegistry[10];
const headResponse =
  listLine.versions[listLine.latestMinor].contract.responseSchema;
const answerLine = hostRpcRegistry[METHOD];
const answerRequest = answerLine[1].versions[0].contract.requestSchema;
const answerResponse = answerLine[1].versions[0].contract.responseSchema;

const ROW_KEYS = [
  "aliases",
  "personNotice",
  "terminalOnThisComputer",
  "otherNames",
] as const;

const profileAuth = {
  status: "authenticated" as const,
  badgeText: null,
  label: null,
  detail: null,
};

const profileFields = {
  authType: "oauth" as const,
  auth: profileAuth,
  identity: null,
  usageUpdatedAt: null,
  rateLimitStatus: "ok" as const,
  rateLimitLimitedScopes: null,
  duplicateOfProfileId: null,
  accentColor: null,
  ambientDriftNotice: null,
  enabled: true,
};

const ambient = {
  ...profileFields,
  profileId: "ambient",
  kind: "ambient" as const,
  label: "Terminal account",
};

const managed = {
  ...profileFields,
  profileId: "managed-1",
  kind: "managed" as const,
  label: "Work",
};

function providerRow<Profile extends object>(profiles: readonly Profile[]) {
  return {
    providerId: "claude-code" as const,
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
    profiles,
  };
}

function listResponse<Profile extends object>(profiles: readonly Profile[]) {
  return { providers: [providerRow(profiles)], native: null };
}

const liveSyncAnswer = {
  ...listResponse([
    {
      ...ambient,
      aliases: ["former-ambient"],
      personNotice: "waiting" as const,
      terminalOnThisComputer: false,
      otherNames: ["Personal"],
    },
    {
      ...managed,
      aliases: ["former-managed"],
      personNotice: "needs-sign-in" as const,
      terminalOnThisComputer: true,
      otherNames: ["Former"],
    },
  ]),
  removedProfiles: [
    {
      providerId: "claude-code",
      profileId: "removed-1",
      aliases: ["removed-alias"],
    },
  ],
  offersSignIns: true,
};

describe("providers.list profile-sync and offersSignIns contracts", () => {
  it("keeps the four row keys, removedProfiles, and offersSignIns on the live response", () => {
    const live = headResponse.parse(liveSyncAnswer);
    expect(live.removedProfiles).toEqual(liveSyncAnswer.removedProfiles);
    expect(live.offersSignIns).toBe(true);
    expect(live.providers[0]?.profiles[0]).toMatchObject({
      aliases: ["former-ambient"],
      personNotice: "waiting",
      terminalOnThisComputer: false,
      otherNames: ["Personal"],
    });
    expect(live.providers[0]?.profiles[1]).toMatchObject({
      terminalOnThisComputer: true,
      personNotice: "needs-sign-in",
      otherNames: ["Former"],
    });
    const withoutOffersSignIns = {
      providers: liveSyncAnswer.providers,
      native: null,
      removedProfiles: liveSyncAnswer.removedProfiles,
    };
    expect(
      headResponse.parse({ ...withoutOffersSignIns, offersSignIns: false })
        .offersSignIns,
    ).toBe(false);
    expect(headResponse.parse(withoutOffersSignIns)).not.toHaveProperty(
      "offersSignIns",
    );
  });
});

describe("providers.list profile-sync field fallback", () => {
  it("drops an unknown personNotice or a malformed otherNames and keeps the row", () => {
    const parsed = headResponse.parse(
      listResponse([
        {
          ...ambient,
          aliases: ["former-ambient"],
          personNotice: "removed",
          terminalOnThisComputer: false,
          otherNames: ["Personal"],
        },
        {
          ...managed,
          aliases: ["former-managed"],
          personNotice: "needs-sign-in",
          terminalOnThisComputer: true,
          otherNames: [""],
        },
      ]),
    );
    const profiles = parsed.providers[0]?.profiles;
    expect(profiles).toHaveLength(2);
    expect(profiles?.[0]).toMatchObject({
      profileId: "ambient",
      kind: "ambient",
      enabled: true,
      aliases: ["former-ambient"],
      terminalOnThisComputer: false,
      otherNames: ["Personal"],
    });
    expect(profiles?.[0]?.personNotice).toBeUndefined();
    expect(profiles?.[0]?.readability?.kind).not.toBe("unreadable");
    expect(profiles?.[1]).toMatchObject({
      profileId: "managed-1",
      kind: "managed",
      enabled: true,
      personNotice: "needs-sign-in",
      terminalOnThisComputer: true,
      rateLimitStatus: "ok",
    });
    expect(profiles?.[1]?.otherNames).toBeUndefined();
    expect(profiles?.[1]?.readability?.kind).not.toBe("unreadable");
  });
});

describe("providerProfileSchema mutation echo", () => {
  const echoedProfile = {
    ...managed,
    aliases: ["former-managed"],
    personNotice: "waiting" as const,
    terminalOnThisComputer: true,
    otherNames: ["Personal"],
  };

  it("strips the four keys from the shared profile schema", () => {
    const parsed = providerProfileSchema.parse(echoedProfile);
    for (const key of ROW_KEYS) {
      expect(parsed).not.toHaveProperty(key);
    }
    expect(parsed).toMatchObject({
      profileId: "managed-1",
      kind: "managed",
      label: "Work",
      enabled: true,
    });
  });

  it("strips the four keys from a providers.setEnabled echo", () => {
    const echo =
      hostRpcRegistry["providers.setEnabled"][2].versions[2].contract
        .responseSchema;
    const parsed = echo.parse({
      state: providerRow([echoedProfile]),
    });
    const profile = parsed.state.profiles[0];
    expect(profile).toMatchObject({
      profileId: "managed-1",
      label: "Work",
    });
    for (const key of ROW_KEYS) {
      expect(profile).not.toHaveProperty(key);
    }
  });
});

describe("providers.answerProfileName", () => {
  const validRequest = {
    providerId: "claude-code" as const,
    profileId: "managed-1",
    label: "n".repeat(64),
  };

  it("is registered at 1.0 off the released floor", () => {
    expect(() =>
      validateVersionedRpcRegistry({
        [METHOD]: hostRpcRegistry[METHOD],
      }),
    ).not.toThrow();
    expect(RELEASED_FLOOR_METHOD_NAMES).not.toContain(METHOD);
    expect(answerLine.degrade).toEqual({ kind: "unsupported" });
    expect(answerLine[1].latestMinor).toBe(0);

    const split = splitConnectionManifest(
      hostRpcRegistry,
      RELEASED_FLOOR_METHOD_NAMES,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    expect(split.optionalManifest[METHOD]).toEqual({ major: 1, minor: 0 });
    expect(split.manifest[METHOD]).toBeUndefined();
  });

  it("is an advisory finding against a peer that does not advertise it", () => {
    const mine = buildProtocolSurface({
      unary: { [METHOD]: hostRpcRegistry[METHOD] },
      unaryFloorMethodNames: RELEASED_FLOOR_METHOD_NAMES,
      stream: {},
    });
    const theirs = buildProtocolSurface({
      unary: {},
      unaryFloorMethodNames: RELEASED_FLOOR_METHOD_NAMES,
      stream: {},
    });
    const result = checkSurfaceCompatibility({
      mine,
      theirs,
      theirsLabel: "released",
      exceptions: [],
    });
    expect(result.blocking).toEqual([]);
    expect(result.findings).toEqual([
      expect.objectContaining({
        method: METHOD,
        family: "unary",
        severity: "advisory",
      }),
    ]);
    expect(result.findings[0]?.detail).toContain("unsupported");
  });

  it("answers unsupported when the peer does not advertise the method", async () => {
    await expect(
      resolveUnavailableMethodDegrade({
        registry: hostRpcRegistry,
        method: METHOD,
        methodRegistry: answerLine,
        clientCanonical: { major: 1, minor: 0 },
        clientManifest: { [METHOD]: { major: 1, minor: 0 } },
        hostManifest: {},
        params: validRequest,
        requestId: "req-answer-name",
        execute: () => Promise.reject(new Error("fallback must not run")),
      }),
    ).rejects.toMatchObject({
      code: "E_HOST_UNSUPPORTED",
      method: METHOD,
      fatalDetails: {
        code: "E_HOST_UNSUPPORTED",
        upgradeGuidance: {
          clientShouldUpgrade: false,
          hostShouldUpgrade: true,
        },
      },
    });
  });

  it("parses a 64-character label and rejects an empty or 65-character one", () => {
    expect(answerRequest.parse(validRequest)).toEqual(validRequest);
    expect(
      answerRequest.safeParse({ ...validRequest, label: "" }).success,
    ).toBe(false);
    expect(
      answerRequest.safeParse({ ...validRequest, label: "n".repeat(65) })
        .success,
    ).toBe(false);
  });

  it("parses a label and rejects a response without one", () => {
    expect(answerResponse.parse({ label: "Ada" })).toEqual({ label: "Ada" });
    expect(answerResponse.safeParse({}).success).toBe(false);
  });
});
