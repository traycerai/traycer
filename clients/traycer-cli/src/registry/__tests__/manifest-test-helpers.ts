import { sha256 } from "./fault-server-test-helpers";
import {
  signFeedPayload,
  type FeedSigningKey,
} from "./signed-feed-test-helpers";

export function signedManifest(
  data: Record<string, unknown>,
  key: FeedSigningKey,
): string {
  const now = Date.now();
  return signFeedPayload(
    JSON.stringify({
      ...data,
      schemaVersion: 2,
      feed: "host",
      target: "production",
      policyRevision: 1,
      policyDigest: "a".repeat(64),
      generatedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 90 * 24 * 60 * 60 * 1000).toISOString(),
    }),
    key,
  );
}

export interface ArchiveMirror {
  readonly url: string;
  readonly signatureUrl: string;
}

// One darwin-arm64 version whose archive is the six bytes "abcdef".
export function archiveManifestData(
  baseUrl: string,
  publicKeyId: string,
  mirrors: readonly ArchiveMirror[],
): Record<string, unknown> {
  return {
    latest: "1.5.0",
    versions: [
      {
        version: "1.5.0",
        releasedAt: "2026-05-15T12:00:00Z",
        releaseNotesUrl: "https://example.com/notes/1.5.0",
        yanked: false,
        deprecationReason: null,
        requiredCliVersion: null,
        platforms: {
          "darwin-arm64": {
            available: true,
            unavailableReason: null,
            url: `${baseUrl}/archive`,
            sizeBytes: 6,
            sha256: sha256("abcdef"),
            signatureUrl: `${baseUrl}/archive.minisig`,
            signatureAlgorithm: "minisign",
            publicKeyId,
            mirrors,
          },
        },
      },
    ],
  };
}
