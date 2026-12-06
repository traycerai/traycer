import { Buffer } from "node:buffer";
import { createHash, createPublicKey, verify } from "node:crypto";
import { ReleaseVerifyError } from "./errors";
import type { ParsedMinisignPublicKey } from "./keys";

// Minisign signature verification using Node's built-in Ed25519 +
// BLAKE2b-512 primitives. We deliberately depend on no third-party
// crypto package - both algorithms ship with Node 24, and shrinking the
// trust surface is exactly what the registry signature chain is for.
//
// Signature file format (text):
//
//   untrusted comment: <free text>
//   <base64: 2-byte algo || 8-byte keyId || 64-byte signature>
//   trusted comment: <free text>
//   <base64: 64-byte global signature over (signature || trusted_comment_bytes)>
//
// Algorithm tag:
//   "Ed" = pure Ed25519 (signs the file bytes directly; supported but
//          unusual for large archives).
//   "ED" = pre-hashed Ed25519: the file is hashed with BLAKE2b-512 and
//          the 64-byte digest is the signed message. This is the mode
//          modern `minisign -S` uses by default and the only mode we
//          publish host archives in.
//
// Global signature: signs `signature_bytes || trusted_comment_utf8` so
// the trusted comment can't be tampered with independently. The
// returned `trustedComment` is therefore a safe field to record on the
// install record / surface to the user.

// SPKI prefix for an Ed25519 public key. Concat with the 32-byte raw
// key to get a DER blob Node's `createPublicKey({ format: "der" })`
// will accept. The bytes are the fixed AlgorithmIdentifier + BIT STRING
// envelope from RFC 8410 §4.
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

export interface ParsedMinisignSignature {
  readonly algorithm: "pure" | "prehashed";
  readonly keyId: string;
  readonly signature: Uint8Array;
  readonly globalSignature: Uint8Array;
  readonly trustedComment: string;
  readonly untrustedComment: string;
}

export interface VerifyMinisignResult {
  readonly keyId: string;
  readonly trustedComment: string;
  readonly algorithm: "pure" | "prehashed";
}

export function parseMinisignSignatureFile(
  raw: string,
  sourceLabel: string,
): ParsedMinisignSignature {
  // Tolerate trailing whitespace/blank lines but be strict about the
  // 4 required lines we care about. Order is fixed by the minisign spec.
  const allLines = raw.split(/\r?\n/);
  // Drop trailing empty lines so we can detect missing fields cleanly.
  while (allLines.length > 0 && allLines[allLines.length - 1] === "") {
    allLines.pop();
  }
  if (allLines.length < 4) {
    throw signatureMalformed(
      sourceLabel,
      `expected 4 lines, got ${allLines.length}`,
    );
  }
  const untrustedHeader = allLines[0] ?? "";
  const signatureLine = allLines[1] ?? "";
  const trustedHeader = allLines[2] ?? "";
  const globalLine = allLines[3] ?? "";
  const untrustedPrefix = "untrusted comment: ";
  const trustedPrefix = "trusted comment: ";
  if (!untrustedHeader.startsWith(untrustedPrefix)) {
    throw signatureMalformed(
      sourceLabel,
      "line 1 must start with 'untrusted comment: '",
    );
  }
  if (!trustedHeader.startsWith(trustedPrefix)) {
    throw signatureMalformed(
      sourceLabel,
      "line 3 must start with 'trusted comment: '",
    );
  }
  const untrustedComment = untrustedHeader.slice(untrustedPrefix.length);
  const trustedComment = trustedHeader.slice(trustedPrefix.length);

  const sigPayload = decodeBase64(
    signatureLine,
    sourceLabel,
    "signature payload",
  );
  if (sigPayload.length !== 74) {
    throw signatureMalformed(
      sourceLabel,
      `signature payload length=${sigPayload.length}, expected 74 (2 algo + 8 keyId + 64 sig)`,
    );
  }
  const algoTag = sigPayload.subarray(0, 2).toString("ascii");
  let algorithm: "pure" | "prehashed";
  if (algoTag === "Ed") {
    algorithm = "pure";
  } else if (algoTag === "ED") {
    algorithm = "prehashed";
  } else {
    throw signatureMalformed(
      sourceLabel,
      `unsupported algorithm tag '${algoTag}' (expected 'Ed' or 'ED')`,
    );
  }
  const keyId = sigPayload.subarray(2, 10).toString("hex");
  const signature = new Uint8Array(sigPayload.subarray(10, 74));

  const globalPayload = decodeBase64(
    globalLine,
    sourceLabel,
    "global signature payload",
  );
  if (globalPayload.length !== 64) {
    throw signatureMalformed(
      sourceLabel,
      `global signature length=${globalPayload.length}, expected 64`,
    );
  }
  const globalSignature = new Uint8Array(globalPayload);

  return {
    algorithm,
    keyId,
    signature,
    globalSignature,
    trustedComment,
    untrustedComment,
  };
}

// Verifies a detached signature over `bytes`, in either algorithm. Fails
// closed (HOST_VERIFY_FAILED) unless both the signature and the
// trusted-comment signature verify against a trusted key.
export function verifyMinisignBytes(
  bytes: Uint8Array,
  signatureText: string,
  sourceLabel: string,
  keys: readonly ParsedMinisignPublicKey[],
): VerifyMinisignResult {
  return verifyMinisignContent(bytes, signatureText, sourceLabel, keys);
}

function verifyMinisignContent(
  content: Uint8Array | string,
  signatureText: string,
  sourceLabel: string,
  keys: readonly ParsedMinisignPublicKey[],
): VerifyMinisignResult {
  const parsed = parseMinisignSignatureFile(signatureText, sourceLabel);
  const trustedKey = keys.find(
    (key) => key.keyId.toLowerCase() === parsed.keyId.toLowerCase(),
  );
  if (trustedKey === undefined) {
    const detail = "signature key is not trusted";
    throw new ReleaseVerifyError({
      code: "HOST_VERIFY_FAILED",
      message: `minisign signature at ${sourceLabel}: ${detail}`,
      reason: "minisign-key-untrusted",
      details: { sourceLabel, detail },
    });
  }
  const bytes =
    typeof content === "string" ? Buffer.from(content, "utf8") : content;
  const message =
    parsed.algorithm === "prehashed"
      ? createHash("blake2b512").update(bytes).digest()
      : bytes;
  return verifyMinisignMessage(message, parsed, trustedKey, sourceLabel);
}

export function verifyMinisignPayload(
  payload: string,
  signatureText: string,
  signatureSourceLabel: string,
  trustedKeys: readonly ParsedMinisignPublicKey[],
): VerifyMinisignResult {
  return verifyMinisignContent(
    payload,
    signatureText,
    signatureSourceLabel,
    trustedKeys,
  );
}

// `message` is what the signature's algorithm signs: the content itself for
// `pure`, its BLAKE2b-512 for `prehashed`. The caller has already matched
// `trustedKey` to the signature's key id.
export function verifyMinisignMessage(
  message: Uint8Array,
  parsed: ParsedMinisignSignature,
  trustedKey: ParsedMinisignPublicKey,
  signatureSourceLabel: string,
): VerifyMinisignResult {
  const publicKey = createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, trustedKey.publicKey]),
    format: "der",
    type: "spki",
  });
  const archiveOk = verify(null, message, publicKey, parsed.signature);
  if (!archiveOk) {
    throw new ReleaseVerifyError({
      code: "HOST_VERIFY_FAILED",
      message: `minisign verify: archive signature did not verify against trusted key id '${parsed.keyId}'`,
      reason: "minisign-signature-invalid",
      details: {
        signatureKeyId: parsed.keyId,
        signatureSource: signatureSourceLabel,
        algorithm: parsed.algorithm,
      },
    });
  }
  const globalMessage = Buffer.concat([
    parsed.signature,
    Buffer.from(parsed.trustedComment, "utf8"),
  ]);
  const globalOk = verify(
    null,
    globalMessage,
    publicKey,
    parsed.globalSignature,
  );
  if (!globalOk) {
    throw new ReleaseVerifyError({
      code: "HOST_VERIFY_FAILED",
      message: `minisign verify: trusted-comment global signature did not verify against trusted key id '${parsed.keyId}'`,
      reason: "minisign-trusted-comment-invalid",
      details: {
        signatureKeyId: parsed.keyId,
        signatureSource: signatureSourceLabel,
      },
    });
  }
  return {
    keyId: parsed.keyId,
    trustedComment: parsed.trustedComment,
    algorithm: parsed.algorithm,
  };
}

function decodeBase64(
  line: string,
  sourceLabel: string,
  fieldName: string,
): Buffer {
  const trimmed = line.trim();
  if (trimmed.length === 0) {
    throw signatureMalformed(sourceLabel, `${fieldName} line is empty`);
  }
  // Buffer.from with base64 silently drops invalid chars, so do a round-
  // trip check to surface malformed payloads loudly.
  const decoded = Buffer.from(trimmed, "base64");
  const reencoded = decoded.toString("base64");
  // Tolerate trailing padding differences only.
  const stripPad = (s: string): string => s.replace(/=+$/, "");
  if (stripPad(reencoded) !== stripPad(trimmed)) {
    throw signatureMalformed(sourceLabel, `${fieldName} is not valid base64`);
  }
  return decoded;
}

function signatureMalformed(
  sourceLabel: string,
  detail: string,
): ReleaseVerifyError {
  return new ReleaseVerifyError({
    code: "HOST_VERIFY_FAILED",
    message: `minisign signature at ${sourceLabel}: ${detail}`,
    reason: "minisign-malformed",
    details: { sourceLabel, detail },
  });
}
