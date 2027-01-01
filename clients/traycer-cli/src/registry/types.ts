// Discover host releases through the registry and verify the platform
// archive's SHA-256 and minisign signature before unpacking it.

import type { HostStoreFormats } from "@traycer/protocol/host/store-formats";
import type { HostPlatformKey } from "@traycer-clients/shared/release-verify/platform-key";

export type { HostPlatformKey };

export interface HostPlatformAsset {
  readonly mirrors?: readonly {
    readonly url: string;
    readonly signatureUrl: string;
  }[];
  readonly descriptorUrl?: string;
  readonly available: boolean;
  readonly unavailableReason: string | null;
  readonly url: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly signatureUrl: string;
  readonly signatureAlgorithm: "minisign";
  readonly publicKeyId: string;
}

export interface HostVersionEntry {
  readonly version: string;
  readonly releasedAt: string;
  readonly releaseNotesUrl: string;
  readonly yanked: boolean;
  readonly deprecationReason: string | null;
  readonly requiredCliVersion: string | null;
  /**
   * The on-disk store formats this host build writes, or `null` when the entry
   * predates the field. Published from 1.3.0 on; earlier entries are covered by
   * the fixed table in `@traycer/protocol/host/store-formats`, and an entry
   * above that table's ceiling with no field is treated as UNKNOWN, which the
   * downgrade floor refuses.
   */
  readonly storeFormats: HostStoreFormats | null;
  /**
   * The oldest client generation the host accepts. Release tooling checks it
   * before promoting client builds, and `evaluateHostClientFloor` before an
   * install. Older entries may omit it, and null means no declared floor. The
   * host enforces its own at connection time.
   */
  readonly minimumEpoch: number | null;
  readonly platforms: Readonly<Record<string, HostPlatformAsset>>;
}

export interface HostVersionsManifest {
  readonly schemaVersion: 1;
  readonly generatedAt: string;
  readonly latest: string;
  readonly versions: readonly HostVersionEntry[];
}

export interface RegistryClient {
  fetchManifest(): Promise<HostVersionsManifest>;
  // Resolve latest or an explicit version for the requested platform.
  resolveAsset(
    versionRequest: string,
    platformKey: HostPlatformKey,
  ): Promise<{
    readonly entry: HostVersionEntry;
    readonly asset: HostPlatformAsset;
  }>;
  // Return the verified archive's path on local disk.
  downloadAndVerify(
    entry: HostVersionEntry,
    asset: HostPlatformAsset,
    onProgress: (progress: {
      downloadedBytes: number;
      totalBytes: number;
    }) => void,
  ): Promise<{
    readonly archivePath: string;
    readonly archiveSha256: string;
    readonly signatureKeyId: string;
    readonly signatureVerifiedAt: string;
  }>;
}
