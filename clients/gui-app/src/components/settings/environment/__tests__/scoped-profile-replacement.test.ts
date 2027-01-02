import { beforeEach, describe, expect, it, vi } from "vitest";
import { SETTINGS_REFUSED_MESSAGE } from "@traycer-clients/shared/environment/environment-cloud";
import { verifyProfileAnswer } from "../scoped-profile-replacement";

const PROFILE_ID = "00000000-0000-4000-8000-000000000001";
const ATTEMPT_ID = "00000000-0000-4000-8000-000000000002";
const OTHER_ATTEMPT_ID = "00000000-0000-4000-8000-000000000003";
const EXPIRES_AT = "2030-01-02T03:04:05.000Z";

const DEVICE_TARGET = {
  profileId: PROFILE_ID,
  harnessId: "openai",
  kind: "device_auth" as const,
};
const OAUTH_TARGET = { ...DEVICE_TARGET, kind: "oauth_code" as const };

const DEVICE_PENDING = {
  ...DEVICE_TARGET,
  status: "pending",
  attemptId: ATTEMPT_ID,
  deviceCode: {
    userCode: "ABCD-EFGH",
    verificationUri: "https://example.com/device",
    expiresAt: EXPIRES_AT,
    intervalSeconds: 5,
  },
  signIn: null,
};

const authorization = {
  attemptId: ATTEMPT_ID,
  authorizationId: "00000000-0000-4000-8000-000000000004",
};
const connected = {
  ...DEVICE_TARGET,
  status: "connected",
  attemptId: ATTEMPT_ID,
  signInAuthorization: authorization,
};

describe("verifyProfileAnswer", () => {
  beforeEach(() => {
    const clock = vi
      .spyOn(Date, "now")
      .mockReturnValue(Date.parse(EXPIRES_AT) - 60_000);
    return () => clock.mockRestore();
  });

  it("returns the matching pending device authorization details", () => {
    expect(
      verifyProfileAnswer(DEVICE_PENDING, DEVICE_TARGET, ATTEMPT_ID),
    ).toEqual({
      kind: "device_auth",
      attemptId: ATTEMPT_ID,
      url: "https://example.com/device",
      code: "ABCD-EFGH",
      expiresAt: Date.parse(EXPIRES_AT),
      intervalMs: 5000,
    });
  });

  it("refuses the device authorization at its expiry time", () => {
    vi.mocked(Date.now).mockReturnValue(Date.parse(EXPIRES_AT));
    expect(() =>
      verifyProfileAnswer(DEVICE_PENDING, DEVICE_TARGET, ATTEMPT_ID),
    ).toThrow(SETTINGS_REFUSED_MESSAGE);
  });

  it("returns a pending OAuth authorization for a new attempt", () => {
    const oauth = {
      ...OAUTH_TARGET,
      status: "pending",
      attemptId: ATTEMPT_ID,
      deviceCode: null,
      signIn: {
        url: "https://example.com/sign-in",
        expiresAt: EXPIRES_AT,
      },
    };
    expect(verifyProfileAnswer(oauth, OAUTH_TARGET, null)).toEqual({
      kind: "oauth_code",
      attemptId: ATTEMPT_ID,
      url: "https://example.com/sign-in",
      expiresAt: Date.parse(EXPIRES_AT),
    });
  });

  it("returns verified authorization when its attempt UUID matches", () => {
    expect(verifyProfileAnswer(connected, DEVICE_TARGET, ATTEMPT_ID)).toEqual({
      kind: "verified",
      signInAuthorization: authorization,
    });
  });

  it.each([
    {
      reason: "missing authorization",
      row: { ...connected, signInAuthorization: undefined },
    },
    {
      reason: "authorization for another attempt",
      row: {
        ...connected,
        signInAuthorization: { ...authorization, attemptId: OTHER_ATTEMPT_ID },
      },
    },
    {
      reason: "a response for another attempt",
      row: { ...connected, attemptId: OTHER_ATTEMPT_ID },
    },
    {
      reason: "a pending device code for another attempt",
      row: { ...DEVICE_PENDING, attemptId: OTHER_ATTEMPT_ID },
    },
  ])("refuses $reason", ({ row }) => {
    expect(() => verifyProfileAnswer(row, DEVICE_TARGET, ATTEMPT_ID)).toThrow(
      SETTINGS_REFUSED_MESSAGE,
    );
  });

  it("refuses a verified response when the caller has no attempt UUID", () => {
    expect(() => verifyProfileAnswer(connected, DEVICE_TARGET, null)).toThrow(
      SETTINGS_REFUSED_MESSAGE,
    );
  });

  it.each([
    {
      field: "profile",
      target: {
        ...DEVICE_TARGET,
        profileId: "00000000-0000-4000-8000-000000000005",
      },
    },
    {
      field: "harness",
      target: { ...DEVICE_TARGET, harnessId: "other-harness" },
    },
    { field: "kind", target: OAUTH_TARGET },
  ])("refuses a response with the wrong target $field", ({ target }) => {
    expect(() =>
      verifyProfileAnswer(DEVICE_PENDING, target, ATTEMPT_ID),
    ).toThrow(SETTINGS_REFUSED_MESSAGE);
  });
});
