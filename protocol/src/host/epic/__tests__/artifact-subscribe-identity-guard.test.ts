import { describe, expect, it } from "vitest";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/index";
import {
  ARTIFACT_SUBSCRIBE_IDENTITY_GUARD_MINOR,
  artifactSubscribeV15,
  artifactSubscribeV19,
} from "@traycer/protocol/host/epic/artifact-subscribe";

const open = {
  epicId: "e",
  artifactId: "a",
  authorityEpoch: "epoch-1",
} as const;

const unavailable = {
  kind: "unavailable",
  hasBinaryPayload: false,
  authorityEpoch: "epoch-1",
  artifactId: "a",
  code: "identityChanged",
  reason: "the artifact at this id was replaced",
  terminal: true,
} as const;

describe("artifact.subscribe@1.9", () => {
  const openRequest = artifactSubscribeV19.openRequestSchema;

  it("is the registry's latest line", () => {
    const line = hostStreamRpcRegistry["artifact.subscribe"][1];
    expect(line.latestMinor).toBe(ARTIFACT_SUBSCRIBE_IDENTITY_GUARD_MINOR);
    expect(
      line.versions[ARTIFACT_SUBSCRIBE_IDENTITY_GUARD_MINOR].contract,
    ).toBe(artifactSubscribeV19);
  });

  it("opens unguarded with a null guard, or guarded with a string", () => {
    expect(
      openRequest.safeParse({ ...open, identityGuard: null }).success,
    ).toBe(true);
    expect(
      openRequest.safeParse({ ...open, identityGuard: "guard" }).success,
    ).toBe(true);
  });

  it("refuses an open with no identity guard key", () => {
    expect(openRequest.safeParse(open).success).toBe(false);
  });

  it("takes a guard of 1 to 512 characters", () => {
    const guarded = (identityGuard: string) =>
      openRequest.safeParse({ ...open, identityGuard }).success;
    expect(guarded("g".repeat(512))).toBe(true);
    expect(guarded("")).toBe(false);
    expect(guarded("g".repeat(513))).toBe(false);
  });

  it("states identityChanged only as terminal, while another code may still be transient", () => {
    const schema = artifactSubscribeV19.serverFrameSchema;
    expect(schema.safeParse({ ...unavailable, terminal: false }).success).toBe(
      false,
    );
    expect(
      schema.safeParse({
        ...unavailable,
        code: "bodyUnavailable",
        terminal: false,
      }).success,
    ).toBe(true);
  });

  it("states identityChanged as a reason a body is unavailable, which @1.5 does not know", () => {
    expect(
      artifactSubscribeV19.serverFrameSchema.safeParse(unavailable).success,
    ).toBe(true);
    expect(
      artifactSubscribeV15.serverFrameSchema.safeParse(unavailable).success,
    ).toBe(false);
  });
});
