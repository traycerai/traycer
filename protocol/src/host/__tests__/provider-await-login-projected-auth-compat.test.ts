import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import {
  providersAwaitLoginResponseSchema,
  providersListResponseSchema,
} from "@traycer/protocol/host/provider-schemas";

/**
 * Mirrors the host's projected Kimi completion response (traycer-internal
 * #6345), `traycerai/traycer#2363`.
 *
 * Kimi's credential-file probe can only read `configured`. After a successful
 * `kimi login` the host lifts it to `authenticated` on the
 * `providers.awaitLogin` RESPONSE alone: the projection is
 * `{ ...rawAuth, status: "authenticated" }`, so the badge, label and detail
 * stay as the probe read them and no identity is invented. Kimi has no managed
 * profiles, so `profiles` is `[]`. `providers.list` keeps the raw
 * `configured`.
 */
const BADGE = "Kimi account";

const KIMI_STATE_BODY = {
  providerId: "kimi",
  enabled: false,
  disabledBy: null,
  selected: { kind: "bundled" },
  candidates: [
    {
      kind: "bundled",
      path: "/usr/local/bin/kimi",
      version: "2.1.1",
      available: true,
      versionPending: false,
    },
  ],
  authPending: false,
  checkedAt: 1792175804591,
  apiKey: { supported: false, configured: false, source: null },
  terminalAgentArgs: "",
  autoJudge: "traycer",
  envOverrides: [],
  loginCapability: null,
  availabilityPending: false,
  nativeCapabilities: {
    supportedTabs: ["general", "env"],
    mcp: null,
    plugins: null,
    skills: null,
    modelProviders: null,
  },
  cliBinaryResolved: true,
  profiles: [],
  managedInstallState: null,
  packId: null,
  managedVersions: null,
  managedVersionsUnavailable: null,
  nextRunBinary: {
    kind: "bundled",
    path: "/usr/local/bin/kimi",
    version: "2.1.1",
  },
  versionVisibility: null,
  advisory: null,
};

const PROJECTED_AUTH = {
  status: "authenticated",
  badgeText: BADGE,
  label: null,
  detail: null,
};

const RAW_AUTH = { ...PROJECTED_AUTH, status: "configured" };

const AWAIT_LOGIN_BODY = {
  state: { ...KIMI_STATE_BODY, auth: PROJECTED_AUTH },
  existingProfileId: null,
  codeRejected: false,
  refusal: null,
};

const LIST_BODY = {
  providers: [{ ...KIMI_STATE_BODY, auth: RAW_AUTH }],
  native: null,
};

const awaitLogin = hostRpcRegistry["providers.awaitLogin"];
const providersList = hostRpcRegistry["providers.list"];

describe("providers.awaitLogin: a projected Kimi completion on the surviving line", () => {
  it("keeps `authenticated` and the unchanged badge, label and detail on 2.7, the surviving line", () => {
    const parsed =
      awaitLogin[2].versions[7].contract.responseSchema.parse(AWAIT_LOGIN_BODY);
    expect(parsed.state?.providerId).toBe("kimi");
    expect(parsed.state?.auth).toEqual(PROJECTED_AUTH);
    expect(parsed.state?.profiles).toEqual([]);
    expect(parsed).toMatchObject({
      existingProfileId: null,
      codeRejected: false,
      refusal: null,
    });
    expect(providersAwaitLoginResponseSchema.parse(AWAIT_LOGIN_BODY)).toEqual(
      parsed,
    );
  });

  it("changes only the status of the raw reading: the projection is { ...rawAuth, status }", () => {
    const projected =
      providersAwaitLoginResponseSchema.parse(AWAIT_LOGIN_BODY).state?.auth;
    const raw = providersAwaitLoginResponseSchema.parse({
      ...AWAIT_LOGIN_BODY,
      state: { ...KIMI_STATE_BODY, auth: RAW_AUTH },
    }).state?.auth;
    expect(raw?.status).toBe("configured");
    expect(projected).toEqual({ ...raw, status: "authenticated" });
  });
});

describe("providers.list: the Kimi row keeps the raw `configured`", () => {
  it.each([18, 19, 20] as const)(
    "reads the Kimi row as configured, badge unchanged, on 10.%i",
    (minor) => {
      const schema = providersList[10].versions[minor].contract.responseSchema;
      const parsed = schema.parse(LIST_BODY);
      const row = parsed.providers.find(
        (candidate) => candidate.providerId === "kimi",
      );
      expect(row?.auth).toEqual(RAW_AUTH);
    },
  );
});
