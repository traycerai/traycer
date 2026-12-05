import { generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

// How the running Node's ML-DSA behaves: "import-throws" is a Node that cannot
// load the key (22.13), "verify-throws" one that loads it and cannot verify.
const node = vi.hoisted(() => ({
  mode: "native" as "native" | "import-throws" | "verify-throws",
}));

vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return {
    ...actual,
    createPublicKey: (...args: Parameters<typeof actual.createPublicKey>) => {
      if (node.mode === "import-throws") throw new Error("unsupported key");
      return actual.createPublicKey(...args);
    },
    verify: (...args: Parameters<typeof actual.verify>) => {
      if (node.mode === "verify-throws") throw new Error("unsupported verify");
      return actual.verify(...args);
    },
  };
});

import { verifyMldsa65 } from "../mldsa65-verify";

function keyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("ml-dsa-65");
  return {
    raw: publicKey.export({ format: "der", type: "spki" }).subarray(-1952),
    privateKey,
  };
}

const signer = keyPair();
const message = Buffer.from("countersigned message");
const signature = sign(null, message, signer.privateKey);
const flipped = Buffer.from(signature);
flipped[100] ^= 1;

const CASES: ReadonlyArray<readonly [string, Buffer, Buffer, Buffer, boolean]> =
  [
    ["the signed message", signer.raw, message, signature, true],
    ["a flipped signature byte", signer.raw, message, flipped, false],
    ["a different message", signer.raw, Buffer.from("other"), signature, false],
    ["a different key", keyPair().raw, message, signature, false],
  ];

const originalFallback = process.env.TRAYCER_CLI_MLDSA_JS_FALLBACK;

afterEach(() => {
  node.mode = "native";
  if (originalFallback === undefined) {
    delete process.env.TRAYCER_CLI_MLDSA_JS_FALLBACK;
  } else {
    process.env.TRAYCER_CLI_MLDSA_JS_FALLBACK = originalFallback;
  }
});

describe.each(["native", "import-throws", "verify-throws"] as const)(
  "verifyMldsa65 on a %s Node",
  (mode) => {
    it.each(CASES)("judges %s", (_name, key, signed, bytes, expected) => {
      node.mode = mode;

      expect(verifyMldsa65(key, signed, bytes)).toBe(expected);
    });
  },
);

describe("verifyMldsa65 with the JavaScript verifier compiled out", () => {
  it.each(["import-throws", "verify-throws"] as const)(
    "fails closed on a %s Node",
    (mode) => {
      process.env.TRAYCER_CLI_MLDSA_JS_FALLBACK = "0";
      node.mode = mode;

      expect(() => verifyMldsa65(signer.raw, message, signature)).toThrow(
        expect.objectContaining({
          name: "CliError",
          code: "E_HOST_VERIFY_FAILED",
          message: expect.stringContaining(
            "cannot verify ML-DSA-65 signatures",
          ),
        }),
      );
    },
  );

  it("still verifies with Node's own ML-DSA", () => {
    process.env.TRAYCER_CLI_MLDSA_JS_FALLBACK = "0";

    expect(verifyMldsa65(signer.raw, message, signature)).toBe(true);
  });
});

// NIST ACVP-Server vectors, unmodified. The one failing case is from sigVer;
// the two passing ones are valid signatures from sigGen.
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

describe.each(["native", "import-throws"] as const)(
  "verifyMldsa65 against FIPS 204 vectors on a %s Node",
  (mode) => {
    it.each(acvp.cases)(
      "agrees with tgId $tgId tcId $tcId",
      ({ expected, pk, message: signed, signature: bytes }) => {
        node.mode = mode;

        expect(
          verifyMldsa65(
            Buffer.from(pk, "hex"),
            Buffer.from(signed, "hex"),
            Buffer.from(bytes, "hex"),
          ),
        ).toBe(expected);
      },
    );
  },
);
