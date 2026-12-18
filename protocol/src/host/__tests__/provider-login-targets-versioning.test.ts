import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import {
  providerLoginProfileOutcomeSchema,
  providerLoginTargetRefusalSchema,
  providersAwaitLoginRequestSchema,
  providersAwaitLoginResponseSchema,
  providersStartLoginRequestSchemaV18,
  providersStartLoginResponseSchemaV17,
  type ProviderLoginSignInRequest,
  type ProvidersAwaitLoginResponse,
} from "@traycer/protocol/host/provider-schemas";
import { decodeResponsePayload } from "@traycer/protocol/host-transport/remote/rpc-codec";

const startRegistry = hostRpcRegistry["providers.startLogin"];
const awaitRegistry = hostRpcRegistry["providers.awaitLogin"];

// Projection fixture only, not a claim that a host emits these outcomes together.
const startResponseFixture = {
  url: "https://login.example.test/start",
  started: false,
  profileId: "legacy-profile",
  userCode: "ABCD-EFGH",
  failure: "device_auth_unavailable",
  pending: "starting",
  pack: { percent: 60, reason: null, retryAtMs: 1200 },
  targetRefusal: "not-available-yet",
  acceptsCode: null,
} as const;

const signInRequestFixture: ProviderLoginSignInRequest = {
  operationId: "8c6f4f97-8a2c-4b7e-9875-223456789abc",
  environmentId: "environment-fixture",
  sourceHostId: "source-host-fixture",
  sourceSharingGeneration: 3,
  harnessId: "claude-code",
};

const malformedSignInRequestCases = [
  {
    name: "a non-UUID operation id",
    value: { ...signInRequestFixture, operationId: "not-a-uuid" },
  },
  {
    name: "a negative source sharing generation",
    value: { ...signInRequestFixture, sourceSharingGeneration: -1 },
  },
  {
    name: "a fractional source sharing generation",
    value: { ...signInRequestFixture, sourceSharingGeneration: 1.5 },
  },
  {
    name: "an invalid harness id",
    value: { ...signInRequestFixture, harnessId: "Claude Code" },
  },
  { name: "a value of the wrong type", value: "not-a-sign-in-request" },
] satisfies ReadonlyArray<{ name: string; value: unknown }>;

describe("provider login targets and outcomes", () => {
  it("registers start@1.8 and await@2.7 as the canonical lines", () => {
    expect(startRegistry[1].latestMinor).toBe(8);
    expect(Object.keys(startRegistry[1].versions)).toEqual(["8"]);
    expect(awaitRegistry[2].latestMinor).toBe(7);
    expect(Object.keys(awaitRegistry[2].versions)).toEqual(["7"]);
  });

  it("keeps acceptsCode on providers.startLogin@1.8 and rejects an omission", () => {
    for (const acceptsCode of [true, false, null]) {
      const body = providersStartLoginResponseSchemaV17.parse({
        ...startResponseFixture,
        acceptsCode,
      });
      expect(body.acceptsCode).toBe(acceptsCode);
    }
    const { acceptsCode: _omitted, ...missingAcceptsCode } =
      startResponseFixture;
    expect(
      providersStartLoginResponseSchemaV17.safeParse(missingAcceptsCode)
        .success,
    ).toBe(false);
  });

  it("validates detached target, refusal, outcome, and default cases", () => {
    const ordinaryRequest = {
      providerId: "codex",
      profileId: null,
      createProfile: null,
      holderId: null,
    };
    expect(
      providersStartLoginRequestSchemaV18.parse(ordinaryRequest).target,
    ).toBeNull();
    expect(
      providersStartLoginRequestSchemaV18.parse({
        ...ordinaryRequest,
        target: null,
      }).target,
    ).toBeNull();
    expect(
      providersStartLoginRequestSchemaV18.safeParse({
        ...ordinaryRequest,
        target: { kind: "environment", environmentId: "" },
      }).success,
    ).toBe(false);
    expect(
      providersStartLoginRequestSchemaV18.safeParse({
        ...ordinaryRequest,
        target: { kind: "unrecognized-target" },
      }).success,
    ).toBe(false);

    const omittedRefusal = providersStartLoginResponseSchemaV17.parse({
      url: null,
      started: false,
      acceptsCode: null,
    });
    expect(omittedRefusal).not.toHaveProperty("targetRefusal");
    expect(
      providersStartLoginResponseSchemaV17.parse({
        url: null,
        started: false,
        acceptsCode: null,
        targetRefusal: null,
      }).targetRefusal,
    ).toBeNull();
    const malformedRefusal = providersStartLoginResponseSchemaV17.parse({
      url: null,
      started: false,
      acceptsCode: null,
      targetRefusal: "unknown-refusal",
    });
    expect(malformedRefusal.targetRefusal).toBeNull();
    expect(malformedRefusal.started).toBe(false);

    expect(
      providersStartLoginRequestSchemaV18.parse({
        ...ordinaryRequest,
        target: {
          kind: "environment",
          environmentId: "environment-fixture",
        },
      }).target,
    ).toEqual({
      kind: "environment",
      environmentId: "environment-fixture",
      profileId: null,
    });
    expect(
      providersStartLoginRequestSchemaV18.parse({
        ...ordinaryRequest,
        target: { kind: "leave-to-local", profileId: "folder-alias" },
      }).target,
    ).toEqual({ kind: "leave-to-local", profileId: "folder-alias" });

    const refusals = [
      "unsupported-computer",
      "not-authorized",
      "target-unavailable",
      "target-removed",
      "invalid-leave-profile",
      "not-available-yet",
    ] as const;
    for (const refusal of refusals) {
      expect(providerLoginTargetRefusalSchema.parse(refusal)).toBe(refusal);
    }
    expect(
      providerLoginTargetRefusalSchema.safeParse("other-refusal").success,
    ).toBe(false);

    const outcomes = [
      { kind: "waiting-for-profile" },
      { kind: "account-mismatch" },
      { kind: "account-unproven" },
      { kind: "target-refused", reason: "not-authorized" },
      { kind: "target-refused", reason: "target-unavailable" },
      { kind: "target-refused", reason: "target-removed" },
      { kind: "target-refused", reason: "offer-refused" },
      { kind: "target-refused", reason: "profile-sign-out-in-progress" },
      { kind: "staged-for-leave", profileId: "folder-alias" },
      { kind: "signed-in", profileId: "local-profile" },
      { kind: "signed-in", profileId: "local-profile", restoredExisting: true },
      { kind: "already-signed-in", profileId: "destination-profile" },
    ] as const;
    for (const outcome of outcomes) {
      expect(providerLoginProfileOutcomeSchema.parse(outcome)).toEqual(outcome);
    }
    expect(
      providerLoginProfileOutcomeSchema.safeParse({
        kind: "target-refused",
        reason: "provider-error-text",
      }).success,
    ).toBe(false);
    expect(
      providerLoginProfileOutcomeSchema.safeParse({
        kind: "signed-in",
        profileId: "",
      }).success,
    ).toBe(false);

    expect(
      providersAwaitLoginResponseSchema.parse({ state: null }).profileOutcome,
    ).toBeUndefined();
    expect(
      providersAwaitLoginResponseSchema.parse({
        state: null,
        profileOutcome: null,
      }).profileOutcome,
    ).toBeNull();
    const malformedOutcome = providersAwaitLoginResponseSchema.parse({
      state: null,
      profileOutcome: { kind: "unknown-outcome" },
    });
    expect(malformedOutcome.profileOutcome).toBeNull();
    expect(malformedOutcome.state).toBeNull();
  });

  it("keeps restoration evidence and profileOutcomeEnvironmentId on 2.7", () => {
    const answer = {
      state: null,
      profileOutcome: {
        kind: "signed-in",
        profileId: "record",
        restoredExisting: true,
      },
      profileOutcomeEnvironmentId: "environment",
    };
    const parsed = providersAwaitLoginResponseSchema.parse(answer);
    expect(parsed.profileOutcome).toEqual(answer.profileOutcome);
    expect(parsed.profileOutcomeEnvironmentId).toBe("environment");

    const decoded = decodeResponsePayload<ProvidersAwaitLoginResponse>(
      awaitRegistry,
      { major: 2, minor: 7 },
      { major: 2, minor: 7 },
      answer,
      "response-fixture",
      "providers.awaitLogin",
    );
    expect(decoded.profileOutcome).toEqual(answer.profileOutcome);
    expect(decoded.profileOutcomeEnvironmentId).toBe("environment");
  });

  it("parses a valid providers.awaitLogin@2.7 sign-in request and leaves absent recording fields undefined", () => {
    expect(
      providersAwaitLoginResponseSchema.parse({
        state: null,
        signInRequest: signInRequestFixture,
      }).signInRequest,
    ).toEqual(signInRequestFixture);

    const request = providersAwaitLoginRequestSchema.parse({
      providerId: "codex",
      profileId: null,
      lastSeenReaderCount: 4,
    });
    const response = providersAwaitLoginResponseSchema.parse({
      state: null,
    });

    expect(request.recordedOperationId).toBeUndefined();
    expect(response.signInRequest).toBeUndefined();
  });

  it.each(malformedSignInRequestCases)(
    "reads $name as null for providers.awaitLogin@2.7 sign-in request",
    (testCase) => {
      expect(
        providersAwaitLoginResponseSchema.parse({
          state: null,
          signInRequest: testCase.value,
        }).signInRequest,
      ).toBeNull();
    },
  );
});
