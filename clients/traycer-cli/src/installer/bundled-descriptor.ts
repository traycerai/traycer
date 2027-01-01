import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { hostDescriptorBindingFields } from "@traycer-clients/shared/release-verify/descriptor";
import { MLDSA_SIDECAR_SUFFIX } from "@traycer-clients/shared/release-verify/mldsa";
import { config } from "../config";
import { currentHostPlatformKey } from "../registry/platform-key";
import { loadTrustedKeys, type TrustedKeySet } from "../registry/trusted-keys";
import {
  verifyMinisignArchive,
  type MldsaSidecarCheck,
} from "../registry/minisign";
import { readMldsaSidecarFile } from "../registry/mldsa";
import { verifyLocalAsset } from "../registry/verify-local-asset";
import { installedAppEpoch } from "../registry/app-epoch";
import {
  evaluateHostClientFloor,
  hostClientFloorRefusalMessage,
  isHostClientFloorRefusal,
} from "../registry/client-floor";
import { resolveCliVersion } from "../cli-version";
import { CLI_ERROR_CODES, CliError, cliError } from "../runner/errors";

const descriptorSchema = z
  .object({
    ...hostDescriptorBindingFields,
    publicKeyId: z.string().regex(/^[a-f0-9]{16}$/i),
    requiredCliVersion: z.string().min(1).nullable(),
    minimumEpoch: z.number().int().positive().safe().nullable(),
    storeFormats: z.object({ chatDb: z.number().int().positive().safe() }),
    canonicalUrl: z.string().url(),
  })
  .strict();

export type BundledHostDescriptor = z.infer<typeof descriptorSchema>;

// A bundled countersignature sits beside the minisign signature it covers.
function mldsaSidecarCheck(
  signaturePath: string,
  trusted: TrustedKeySet,
): MldsaSidecarCheck | null {
  if (trusted.mldsaKeys === null) return null;
  const sidecarPath = `${signaturePath}${MLDSA_SIDECAR_SUFFIX}`;
  return {
    readSidecar: () => readMldsaSidecarFile(sidecarPath),
    sidecarSourceLabel: sidecarPath,
    keys: trusted.mldsaKeys,
  };
}

export async function readBundledHostDescriptor(
  archivePath: string,
): Promise<BundledHostDescriptor> {
  const platformKey = currentHostPlatformKey();
  const descriptorPath = join(
    dirname(archivePath),
    `host-runtime-${platformKey}.descriptor.json`,
  );
  try {
    const trusted = await loadTrustedKeys();
    const signaturePath = `${descriptorPath}.minisig`;
    const signature = await verifyMinisignArchive({
      archivePath: descriptorPath,
      signature: await readFile(signaturePath),
      signatureSourceLabel: signaturePath,
      trustedKeys: trusted.keys,
      mldsa: mldsaSidecarCheck(signaturePath, trusted),
    });
    const raw: unknown = JSON.parse(await readFile(descriptorPath, "utf8"));
    const descriptor = descriptorSchema.parse(raw);
    if (
      descriptor.publicKeyId.toLowerCase() !== signature.keyId.toLowerCase()
    ) {
      throw new Error("publicKeyId does not match descriptor signature");
    }
    if (descriptor.platformKey !== platformKey)
      throw new Error("platformKey does not match this platform");
    if (
      config.supportedHostVersion !== null &&
      descriptor.version !== config.supportedHostVersion
    ) {
      throw new Error("version does not match the bundled CLI host pin");
    }
    return descriptor;
  } catch (cause) {
    throw cliError({
      code: CLI_ERROR_CODES.HOST_VERIFY_FAILED,
      message: `bundled host descriptor: ${cause instanceof Error ? cause.message : String(cause)}`,
      details: { descriptorPath },
      exitCode: 1,
    });
  }
}

export async function verifyBundledHostArchive(
  archivePath: string,
  descriptor: BundledHostDescriptor,
): Promise<{
  readonly archiveSha256: string;
  readonly signatureKeyId: string;
  readonly signatureVerifiedAt: string;
}> {
  const floor = evaluateHostClientFloor({
    cliVersion: resolveCliVersion(process.env),
    requiredCliVersion: descriptor.requiredCliVersion,
    minimumEpoch: descriptor.minimumEpoch,
    appEpoch: await installedAppEpoch(config.environment),
  });
  if (isHostClientFloorRefusal(floor)) {
    throw cliError({
      code: CLI_ERROR_CODES.HOST_CLIENT_FLOOR_UNMET,
      message: hostClientFloorRefusalMessage(floor, descriptor.version),
      details: null,
      exitCode: 1,
    });
  }
  try {
    const trusted = await loadTrustedKeys();
    const signaturePath = `${archivePath}.minisig`;
    return await verifyLocalAsset({
      archivePath,
      ...descriptor,
      signature: await readFile(signaturePath),
      signatureSourceLabel: signaturePath,
      trustedKeys: trusted.keys,
      mldsa: mldsaSidecarCheck(signaturePath, trusted),
    });
  } catch (cause) {
    if (cause instanceof CliError) throw cause;
    throw cliError({
      code: CLI_ERROR_CODES.HOST_VERIFY_FAILED,
      message: `bundled host archive: ${cause instanceof Error ? cause.message : String(cause)}`,
      details: { archivePath },
      exitCode: 1,
    });
  }
}
