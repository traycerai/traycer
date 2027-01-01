import type { HostVersionEntry, RegistryClient } from "../../registry/types";

/**
 * A release list with one release that is already staged here: it can be looked
 * up, and a download of it is a failure.
 */
export function stagedReleaseRegistry(version: string): RegistryClient {
  const asset = {
    available: true,
    unavailableReason: null,
    url: `https://example.invalid/${version}.tar.gz`,
    sizeBytes: 1,
    sha256: "c".repeat(64),
    signatureUrl: `https://example.invalid/${version}.tar.gz.minisig`,
    signatureAlgorithm: "minisign" as const,
    publicKeyId: "fixture-key",
  };
  const entry: HostVersionEntry = {
    version,
    releasedAt: "2026-01-01T00:00:00.000Z",
    releaseNotesUrl: `https://example.invalid/${version}`,
    yanked: false,
    deprecationReason: null,
    requiredCliVersion: null,
    minimumEpoch: null,
    storeFormats: null,
    platforms: {},
  };
  return {
    fetchManifest: async () => ({
      schemaVersion: 1,
      generatedAt: "2026-01-01T00:00:00.000Z",
      latest: version,
      versions: [entry],
    }),
    resolveAsset: async () => ({ entry, asset }),
    downloadAndVerify: async () => {
      throw new Error("the staged update should need no transfer");
    },
  };
}
