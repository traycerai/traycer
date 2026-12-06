import { Buffer } from "node:buffer";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ParsedMldsaPublicKey } from "@traycer-clients/shared/release-verify/keys";

const node = vi.hoisted(() => ({
  unavailable: false,
  verifyUnavailable: false,
}));

vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return {
    ...actual,
    createPublicKey: (...args: Parameters<typeof actual.createPublicKey>) => {
      if (node.unavailable) throw new Error("unsupported key");
      return actual.createPublicKey(...args);
    },
    verify: (...args: Parameters<typeof actual.verify>) => {
      if (node.verifyUnavailable) throw new Error("unsupported verify");
      return actual.verify(...args);
    },
  };
});

import { parseMldsaPublicKey, verifyMldsaCountersignature } from "../mldsa";
import { cliMldsa65Fallback } from "../mldsa65-verify";
import { verifyMldsa65 } from "@traycer-clients/shared/release-verify/mldsa65";
import { makeMldsaKey, mldsaSignature } from "./mldsa-test-helpers";

afterEach(() => {
  node.unavailable = false;
  node.verifyUnavailable = false;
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

const acvp = JSON.parse(
  readFileSync(
    new URL("./fixtures/mldsa65-fips204-acvp.json", import.meta.url),
    "utf8",
  ),
) as {
  readonly cases: ReadonlyArray<{
    readonly tgId: number;
    readonly tcId: number;
    readonly expected: boolean;
    readonly pk: string;
    readonly message: string;
    readonly signature: string;
  }>;
};
const selectedVectors = acvp.cases.filter(
  ({ tgId, tcId }) =>
    (tgId === 3 && (tcId === 40 || tcId === 45)) ||
    (tgId === 15 && tcId === 223),
);

describe.each([false, true] as const)(
  "shared ML-DSA verifier with native import unavailable=%s",
  (unavailable) => {
    it.each(selectedVectors)(
      "matches ACVP tgId $tgId tcId $tcId",
      ({ expected, pk, message, signature }) => {
        node.unavailable = unavailable;
        vi.stubEnv("TRAYCER_CLI_MLDSA_JS_FALLBACK", "1");
        expect(
          verifyMldsa65(
            Buffer.from(pk, "hex"),
            Buffer.from(message, "hex"),
            Buffer.from(signature, "hex"),
            cliMldsa65Fallback(),
          ),
        ).toBe(expected);
      },
    );
  },
);

describe("shared ML-DSA verifier when native verification throws", () => {
  it("accepts with the CLI JavaScript fallback", () => {
    const key = makeMldsaKey();
    const content = Buffer.from("release");
    const companion = Buffer.from("minisign signature");
    const sidecar = mldsaSignature(content, companion, key);
    const rawKey = Buffer.from(key.publicKeyText, "base64");
    const message = Buffer.concat([
      Buffer.from("traycer-release-pq-v1\0", "ascii"),
      createHash("blake2b512").update(content).digest(),
      createHash("blake2b512").update(companion).digest(),
    ]);
    node.verifyUnavailable = true;
    vi.stubEnv("TRAYCER_CLI_MLDSA_JS_FALLBACK", "1");
    expect(
      verifyMldsa65(
        rawKey,
        message,
        Buffer.from(sidecar.sig, "base64"),
        cliMldsa65Fallback(),
      ),
    ).toBe(true);
  });

  it("fails closed when the fallback is disabled", () => {
    const key = makeMldsaKey();
    const content = Buffer.from("release");
    const companion = Buffer.from("minisign signature");
    const sidecar = mldsaSignature(content, companion, key);
    const message = Buffer.concat([
      Buffer.from("traycer-release-pq-v1\0", "ascii"),
      createHash("blake2b512").update(content).digest(),
      createHash("blake2b512").update(companion).digest(),
    ]);
    node.verifyUnavailable = true;
    vi.stubEnv("TRAYCER_CLI_MLDSA_JS_FALLBACK", "0");
    expect(() =>
      verifyMldsa65(
        Buffer.from(key.publicKeyText, "base64"),
        message,
        Buffer.from(sidecar.sig, "base64"),
        cliMldsa65Fallback(),
      ),
    ).toThrow(expect.objectContaining({ code: "HOST_VERIFY_FAILED" }));
  });
});
