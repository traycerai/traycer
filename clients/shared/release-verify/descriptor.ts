import { Buffer } from "node:buffer";
import { z } from "zod";
import { ReleaseVerifyError } from "./errors";
import type { HostPlatformKey } from "./platform-key";

// The fields that bind a host release descriptor to one archive.
export const hostDescriptorBindingFields = {
  version: z.string().min(1),
  platformKey: z.enum([
    "darwin-arm64",
    "darwin-x64",
    "linux-arm64",
    "linux-x64",
    "win32-x64",
    "win32-arm64",
  ]),
  sha256: z.string().regex(/^[a-f0-9]{64}$/i),
  sizeBytes: z.number().int().positive().safe(),
};

// Any other key is dropped, not refused: a host reads the descriptors of
// releases newer than itself, which may carry fields it has never seen.
const hostDescriptorBindingSchema = z.object(hostDescriptorBindingFields);

export type HostDescriptorBinding = z.infer<typeof hostDescriptorBindingSchema>;

// The descriptor file's exact bytes. `sha256` is returned in the case it was
// published in, which may be either, so compare it case-insensitively.
export function parseHostDescriptorBinding(
  bytes: Uint8Array,
): HostDescriptorBinding {
  try {
    const raw: unknown = JSON.parse(
      Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString(
        "utf8",
      ),
    );
    return hostDescriptorBindingSchema.parse(raw);
  } catch (cause) {
    throw new ReleaseVerifyError({
      code: "HOST_VERIFY_FAILED",
      message: `host release descriptor: ${cause instanceof Error ? cause.message : String(cause)}`,
      reason: "descriptor-invalid",
      details: null,
    });
  }
}

// Where a host release publishes one platform's signed descriptor, CDN first,
// then the GitHub release; GitHub alone when there is no CDN. Its minisign
// signature and ML-DSA countersignature are at each URL plus `.minisig` and
// `.minisig.mldsa`.
export function hostDescriptorUrls(opts: {
  readonly version: string;
  readonly platformKey: HostPlatformKey;
  readonly releaseRepo: string;
  readonly releaseCdnBaseUrl: string;
}): readonly string[] {
  const fileName = `host-runtime-${opts.platformKey}.descriptor.json`;
  const github = `https://github.com/${opts.releaseRepo}/releases/download/host-v${opts.version}/${fileName}`;
  const cdnBase = opts.releaseCdnBaseUrl.replace(/\/+$/, "");
  return cdnBase.length === 0
    ? [github]
    : [`${cdnBase}/host/${opts.version}/${fileName}`, github];
}
