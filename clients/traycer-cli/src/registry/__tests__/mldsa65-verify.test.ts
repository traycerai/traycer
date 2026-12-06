import { Buffer } from "node:buffer";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ParsedMldsaPublicKey } from "@traycer-clients/shared/release-verify/keys";

const node = vi.hoisted(() => ({ unavailable: false }));

vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return {
    ...actual,
    createPublicKey: (...args: Parameters<typeof actual.createPublicKey>) => {
      if (node.unavailable) throw new Error("unsupported key");
      return actual.createPublicKey(...args);
    },
  };
});

import { parseMldsaPublicKey, verifyMldsaCountersignature } from "../mldsa";

afterEach(() => {
  node.unavailable = false;
  vi.unstubAllEnvs();
});

function fixture() {
  const { publicKey, privateKey } = generateKeyPairSync("ml-dsa-65");
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-1952);
  const trusted = parseMldsaPublicKey(
    Buffer.from(raw).toString("base64"),
    "test",
  );
  const content = Buffer.from("release contents");
  const minisignSignature = Buffer.from("companion minisign signature");
  const message = Buffer.concat([
    Buffer.from("traycer-release-pq-v1\0", "ascii"),
    createHash("blake2b512").update(content).digest(),
    createHash("blake2b512").update(minisignSignature).digest(),
  ]);
  return {
    trusted,
    content,
    minisignSignature,
    signature: {
      v: 1,
      alg: "ML-DSA-65",
      keyId: trusted.keyId,
      sig: sign(null, message, privateKey).toString("base64"),
    },
  };
}

function verify(f: {
  readonly signature: object;
  readonly content: Buffer;
  readonly minisignSignature: Buffer;
  readonly trusted: ParsedMldsaPublicKey;
}): void {
  verifyMldsaCountersignature({
    signature: f.signature,
    sourceLabel: "release.mldsa",
    contentDigest: createHash("blake2b512").update(f.content).digest(),
    minisignSignature: f.minisignSignature,
    keys: [f.trusted],
  });
}

describe("CLI ML-DSA countersignature adapter", () => {
  it("accepts a matching countersignature through the native verifier", () => {
    vi.stubEnv("TRAYCER_CLI_MLDSA_JS_FALLBACK", "0");
    verify(fixture());
  });

  it("accepts a matching countersignature through fallback when native import is unavailable", () => {
    const f = fixture();
    vi.stubEnv("TRAYCER_CLI_MLDSA_JS_FALLBACK", "1");
    node.unavailable = true;
    verify(f);
  });

  it("fails closed when native import and the fallback are unavailable", () => {
    const f = fixture();
    node.unavailable = true;
    vi.stubEnv("TRAYCER_CLI_MLDSA_JS_FALLBACK", "0");
    expect(() => verify(f)).toThrow(
      expect.objectContaining({
        name: "CliError",
        code: "E_HOST_VERIFY_FAILED",
        message: expect.stringContaining("cannot verify ML-DSA-65 signatures"),
      }),
    );
  });
});
