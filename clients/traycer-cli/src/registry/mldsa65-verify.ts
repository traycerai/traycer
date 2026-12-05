import { createPublicKey, verify } from "node:crypto";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { CLI_ERROR_CODES, cliError } from "../runner/errors";

// SubjectPublicKeyInfo envelope (id-ml-dsa-65, 2.16.840.1.101.3.4.3.18)
// around the raw key, so Node imports it as DER.
const MLDSA_65_SPKI_PREFIX = Buffer.from(
  "308207b2300b0609608648016503040312038207a100",
  "hex",
);

// Pure ML-DSA-65 (FIPS 204) verify with an empty context, of a raw 1952-byte
// public key and a 3309-byte signature. Node's own ML-DSA where the running
// Node's crypto has it, else the bundled pure-JavaScript ML-DSA-65; both give
// the same answer. Decided per call by whether Node can do it, never by its
// version string. The packaged CLI embeds a Node that has it, so its build
// compiles the JavaScript verifier out (see `scripts/build-cli-sea.cjs`).
export function verifyMldsa65(
  publicKey: Buffer,
  message: Buffer,
  signature: Buffer,
): boolean {
  const nodeVerdict = verifyWithNodeCrypto(publicKey, message, signature);
  if (nodeVerdict !== null) return nodeVerdict;
  if (process.env.TRAYCER_CLI_MLDSA_JS_FALLBACK !== "0") {
    return ml_dsa65.verify(signature, message, publicKey);
  }
  throw cliError({
    code: CLI_ERROR_CODES.HOST_VERIFY_FAILED,
    message: `this runtime (Node ${process.version}) cannot verify ML-DSA-65 signatures and this build carries no other verifier`,
    details: { nodeVersion: process.version },
    exitCode: 1,
  });
}

// Null when this runtime's crypto cannot do ML-DSA-65. Every 1952-byte string
// is a valid key encoding and the caller checks the signature's length, so the
// key import or the verify throws only on such a runtime.
function verifyWithNodeCrypto(
  publicKey: Buffer,
  message: Buffer,
  signature: Buffer,
): boolean | null {
  try {
    const key = createPublicKey({
      key: Buffer.concat([MLDSA_65_SPKI_PREFIX, publicKey]),
      format: "der",
      type: "spki",
    });
    return verify(null, message, key, signature);
  } catch {
    return null;
  }
}
