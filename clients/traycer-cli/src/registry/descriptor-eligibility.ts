import { createHash } from "node:crypto";
import { lstat, open, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { join } from "node:path";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import {
  hostDescriptorUrls,
  parseHostDescriptorBinding,
  type HostDescriptorBinding,
} from "@traycer-clients/shared/release-verify/descriptor";
import {
  parseMinisignPublicKey,
  parseMldsaPublicKey,
} from "@traycer-clients/shared/release-verify/keys";
import { ReleaseVerifyError } from "@traycer-clients/shared/release-verify/errors";
import { verifyMinisignBytes } from "@traycer-clients/shared/release-verify/minisign";
import {
  parseMldsaSidecar,
  verifyMldsaCountersignature,
} from "@traycer-clients/shared/release-verify/mldsa";
import type { HostPlatformKey } from "@traycer-clients/shared/release-verify/platform-key";
import { CLI_ERROR_CODES, cliError } from "../runner/errors";
import { config, configuredReleaseRepo } from "../config";
import { registryFetch } from "./staging-release-auth";

const EVIDENCE = "staged.descriptor-evidence.json";
const MAX_PART = 64 * 1024;
const MAX_EVIDENCE = 256 * 1024;

interface DescriptorEvidence {
  readonly stageId: string;
  readonly descriptor: string;
  readonly minisign: string;
  readonly mldsa: string;
}

async function fetchBounded(url: string, signal: AbortSignal): Promise<Buffer> {
  const response = await registryFetch(url, { signal });
  if (!response.ok || response.body === null)
    throw new Error("descriptor unavailable");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > MAX_PART) throw new Error("descriptor evidence too large");
      chunks.push(part.value);
    }
  } finally {
    await reader.cancel();
  }
  return Buffer.concat(chunks);
}

function verifiedBinding(evidence: DescriptorEvidence): HostDescriptorBinding {
  if (
    config.hostTrustedPubkeys.length === 0 ||
    config.hostTrustedMldsaPubkeys.length === 0
  )
    throw new Error("descriptor trust unavailable");
  const descriptor = Buffer.from(evidence.descriptor, "base64");
  const minisign = Buffer.from(evidence.minisign, "base64");
  const mldsa = Buffer.from(evidence.mldsa, "base64");
  verifyMinisignBytes(
    descriptor,
    minisign.toString("utf8"),
    "host descriptor",
    config.hostTrustedPubkeys.map((key) =>
      parseMinisignPublicKey(key, "embedded"),
    ),
  );
  verifyMldsaCountersignature({
    signature: parseMldsaSidecar(mldsa.toString("utf8"), "host descriptor"),
    sourceLabel: "host descriptor",
    contentDigest: createHash("blake2b512").update(descriptor).digest(),
    minisignSignature: minisign,
    keys: config.hostTrustedMldsaPubkeys.map((key) =>
      parseMldsaPublicKey(key, "embedded"),
    ),
    fallback: (signature, message, publicKey) =>
      ml_dsa65.verify(signature, message, publicKey),
  });
  return parseHostDescriptorBinding(descriptor);
}

export async function fetchVerifiedDescriptorEvidence(
  version: string,
  platformKey: HostPlatformKey,
  signal: AbortSignal,
): Promise<{
  readonly binding: HostDescriptorBinding;
  readonly evidence: Omit<DescriptorEvidence, "stageId">;
}> {
  const [url] = hostDescriptorUrls({
    version,
    platformKey,
    releaseRepo: configuredReleaseRepo(),
    releaseCdnBaseUrl: "",
  });
  if (url === undefined) throw new Error("descriptor origin unavailable");
  let parts: [Buffer, Buffer, Buffer];
  try {
    parts = await Promise.all([
      fetchBounded(url, signal),
      fetchBounded(`${url}.minisig`, signal),
      fetchBounded(`${url}.minisig.mldsa`, signal),
    ]);
  } catch {
    throw cliError({
      code: CLI_ERROR_CODES.REGISTRY_UNAVAILABLE,
      message: "host descriptor could not be checked now",
      details: { targetVersion: version },
      exitCode: 1,
    });
  }
  const [descriptor, minisign, mldsa] = parts;
  const evidence = {
    descriptor: descriptor.toString("base64"),
    minisign: minisign.toString("base64"),
    mldsa: mldsa.toString("base64"),
  };
  try {
    const binding = verifiedBinding({ ...evidence, stageId: "" });
    if (binding.version !== version || binding.platformKey !== platformKey)
      throw new ReleaseVerifyError({
        code: "HOST_VERIFY_FAILED",
        message: "descriptor target mismatch",
        reason: "descriptor-target-mismatch",
        details: null,
      });
    return { binding, evidence };
  } catch (error) {
    const refused =
      error instanceof ReleaseVerifyError &&
      error.code === "HOST_VERIFY_FAILED" &&
      error.reason !== "mldsa-runtime-unsupported";
    throw cliError({
      code: refused
        ? CLI_ERROR_CODES.HOST_VERIFY_FAILED
        : CLI_ERROR_CODES.REGISTRY_UNAVAILABLE,
      message: refused
        ? "host descriptor signature or binding could not be verified"
        : "host descriptor could not be checked now",
      details: { targetVersion: version },
      exitCode: 1,
    });
  }
}

export function descriptorBindingsMatch(
  a: HostDescriptorBinding,
  b: HostDescriptorBinding,
): boolean {
  return (
    a.version === b.version &&
    a.platformKey === b.platformKey &&
    a.sha256.toLowerCase() === b.sha256.toLowerCase() &&
    a.sizeBytes === b.sizeBytes
  );
}

export async function writeDescriptorEvidence(
  dir: string,
  stageId: string,
  evidence: Omit<DescriptorEvidence, "stageId">,
): Promise<void> {
  await writeFile(
    join(dir, EVIDENCE),
    JSON.stringify({ stageId, ...evidence }),
    { encoding: "utf8", mode: 0o600, flag: "wx" },
  );
}

export type DescriptorEvidenceStatus =
  | "eligible"
  | "ineligible"
  | "unavailable";

export async function descriptorEvidenceStatus(
  dir: string,
  stageId: string,
  expected: HostDescriptorBinding,
): Promise<DescriptorEvidenceStatus> {
  let handle;
  try {
    handle = await open(
      join(dir, EVIDENCE),
      constants.O_RDONLY |
        (constants.O_NOFOLLOW ?? 0) |
        (constants.O_NONBLOCK ?? 0),
    );
  } catch (error) {
    const code =
      error !== null && typeof error === "object" && "code" in error
        ? error.code
        : null;
    return code === "ENOENT" || code === "ELOOP" ? "ineligible" : "unavailable";
  }
  let result: DescriptorEvidenceStatus = "unavailable";
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > MAX_EVIDENCE) {
      result = "ineligible";
    } else {
      const buffer = Buffer.alloc(MAX_EVIDENCE + 1);
      const read = await handle.read(buffer, 0, buffer.length, 0);
      if (read.bytesRead === stat.size) {
        let value: unknown;
        try {
          value = JSON.parse(
            buffer.subarray(0, read.bytesRead).toString("utf8"),
          );
        } catch {
          value = null;
        }
        if (
          value === null ||
          typeof value !== "object" ||
          !("stageId" in value) ||
          value.stageId !== stageId ||
          !("descriptor" in value) ||
          typeof value.descriptor !== "string" ||
          !("minisign" in value) ||
          typeof value.minisign !== "string" ||
          !("mldsa" in value) ||
          typeof value.mldsa !== "string"
        ) {
          result = "ineligible";
        } else if (
          config.hostTrustedPubkeys.length > 0 &&
          config.hostTrustedMldsaPubkeys.length > 0
        ) {
          try {
            result = descriptorBindingsMatch(
              verifiedBinding({
                stageId,
                descriptor: value.descriptor,
                minisign: value.minisign,
                mldsa: value.mldsa,
              }),
              expected,
            )
              ? "eligible"
              : "ineligible";
          } catch (error) {
            if (
              error instanceof ReleaseVerifyError &&
              error.code === "HOST_VERIFY_FAILED" &&
              error.reason !== "mldsa-runtime-unsupported"
            )
              result = "ineligible";
          }
        }
      }
    }
  } catch {
    result = "unavailable";
  }
  try {
    await handle.close();
  } catch {
    return "unavailable";
  }
  return result;
}

export async function checkDescriptorEvidence(
  dir: string,
  stageId: string,
  expected: HostDescriptorBinding,
): Promise<boolean> {
  return (
    (await descriptorEvidenceStatus(dir, stageId, expected)) === "eligible"
  );
}

export function parseExpectedArchiveBinding(
  input: string,
): HostDescriptorBinding {
  const value: unknown = JSON.parse(input);
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).sort().join(",") !==
      "platformKey,sha256,sizeBytes,version" ||
    !("sha256" in value) ||
    typeof value.sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(value.sha256)
  )
    throw new Error("invalid expected archive binding");
  return parseHostDescriptorBinding(Buffer.from(input));
}

// Protected placements carry their original signed evidence into install/.
// An absent sidecar is a legacy installation; an unreadable one is not.
export async function installedDescriptorEvidencePresence(
  dir: string,
): Promise<"present" | "absent" | "unavailable"> {
  try {
    await lstat(join(dir, EVIDENCE));
    return "present";
  } catch (error) {
    return error !== null &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "ENOENT"
      ? "absent"
      : "unavailable";
  }
}
