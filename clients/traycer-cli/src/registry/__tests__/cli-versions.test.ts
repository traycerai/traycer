import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  readSignedFeedMock: vi.fn(),
}));

vi.mock("../signed-feed", () => ({
  readSignedFeed: mocks.readSignedFeedMock,
}));

const { readSignedFeedMock } = mocks;

import {
  fetchCliVersions,
  parseCliFeed,
  readCliFeedCompatibilityEpoch,
  resolveCliAsset,
} from "../cli-versions";
import { CliError } from "../../runner/errors";
import { parsePlatformAsset } from "../manifest-schema";

function acceptedPayload(
  compatibilityEpoch: unknown,
  overrides: Record<string, unknown>,
): Record<string, unknown> {
  const now = Date.now();
  return {
    schemaVersion: 2,
    feed: "cli",
    target: "production",
    policyRevision: 1,
    policyDigest: "a".repeat(64),
    generatedAt: new Date(now).toISOString(),
    latest: "1.2.0",
    expiresAt: new Date(now + 90 * 24 * 60 * 60 * 1000).toISOString(),
    versions: [
      {
        version: "1.2.0",
        compatibilityEpoch,
        releaseNotesUrl: "https://example.com/notes/1.2.0",
        platforms: {},
      },
    ],
    ...overrides,
  };
}

describe("fetchCliVersions compatibilityEpoch", () => {
  beforeEach(() => {
    readSignedFeedMock.mockReset();
  });

  it("returns a stamped positive integer epoch", async () => {
    readSignedFeedMock.mockResolvedValue(acceptedPayload(2, {}));
    expect((await fetchCliVersions()).compatibilityEpoch).toBe(2);
  });

  it("returns null for a malformed stamp rather than throwing", async () => {
    for (const stamp of ["3", 2.5, 0, -1, true, null]) {
      readSignedFeedMock.mockResolvedValueOnce(acceptedPayload(stamp, {}));
      expect((await fetchCliVersions()).compatibilityEpoch).toBeNull();
    }
  });

  it("returns null when the stamp is absent", async () => {
    readSignedFeedMock.mockResolvedValue(acceptedPayload(undefined, {}));
    expect((await fetchCliVersions()).compatibilityEpoch).toBeNull();
  });

  it("still throws on the existing shape violations", async () => {
    readSignedFeedMock.mockResolvedValue(
      acceptedPayload(undefined, { schemaVersion: 3 }),
    );
    await expect(fetchCliVersions()).rejects.toBeInstanceOf(CliError);
    readSignedFeedMock.mockResolvedValue({ schemaVersion: 2 });
    await expect(fetchCliVersions()).rejects.toBeInstanceOf(CliError);
  });
});

describe("readCliFeedCompatibilityEpoch", () => {
  beforeEach(() => {
    readSignedFeedMock.mockReset();
  });

  it("returns the stamp when the feed is readable", async () => {
    readSignedFeedMock.mockResolvedValue(acceptedPayload(2, {}));
    expect(
      await readCliFeedCompatibilityEpoch(new AbortController().signal),
    ).toBe(2);
  });

  it("returns null when the feed is unreachable, never throwing", async () => {
    readSignedFeedMock.mockRejectedValue(new Error("offline"));
    expect(
      await readCliFeedCompatibilityEpoch(new AbortController().signal),
    ).toBeNull();
  });
});

describe("CLI feed gzip descriptors", () => {
  const platformKey = "darwin-arm64";
  const rawAsset = {
    available: true,
    unavailableReason: null,
    url: "https://example.com/traycer-cli-macos-arm64",
    sizeBytes: 120,
    sha256: "a".repeat(64),
    signatureUrl: "https://example.com/traycer-cli-macos-arm64.minisig",
    signatureAlgorithm: "minisign",
    publicKeyId: "0123456789abcdef",
  };
  const feed = (asset: Record<string, unknown>) => ({
    schemaVersion: 2,
    generatedAt: "2026-05-15T12:00:00Z",
    latest: "1.2.0",
    versions: [
      {
        version: "1.2.0",
        releaseNotesUrl: "https://example.com/notes/1.2.0",
        platforms: { [platformKey]: asset },
      },
    ],
  });

  it("preserves an optional gzip descriptor on the resolved CLI asset", () => {
    const gzip = { sizeBytes: 47, sha256: "b".repeat(64) };
    const manifest = parseCliFeed(
      feed({ ...rawAsset, gzip }),
      "test://cli-feed",
    );

    expect(resolveCliAsset(manifest, platformKey)).toMatchObject({
      url: rawAsset.url,
      sizeBytes: rawAsset.sizeBytes,
      sha256: rawAsset.sha256,
      gzip,
    });
  });

  it("keeps old feeds without gzip usable", () => {
    const manifest = parseCliFeed(feed(rawAsset), "test://legacy-cli-feed");
    expect(resolveCliAsset(manifest, platformKey)).toMatchObject({
      url: rawAsset.url,
      sha256: rawAsset.sha256,
    });
    expect(resolveCliAsset(manifest, platformKey).gzip).toBeUndefined();
  });

  it("ignores malformed gzip metadata and retains the raw platform asset", () => {
    for (const gzip of [
      null,
      {},
      { sizeBytes: 0, sha256: "b".repeat(64) },
      { sizeBytes: 47, sha256: "not-a-digest" },
      { sizeBytes: 47.5, sha256: "b".repeat(64) },
    ]) {
      const asset = resolveCliAsset(
        parseCliFeed(feed({ ...rawAsset, gzip }), "test://bad-gzip"),
        platformKey,
      );
      expect(asset.url).toBe(rawAsset.url);
      expect(asset.sha256).toBe(rawAsset.sha256);
      expect(asset.gzip).toBeUndefined();
    }
  });

  it("leaves the host parser's existing raw asset behavior unchanged", () => {
    const parsed = parsePlatformAsset(
      { ...rawAsset, gzip: { sizeBytes: 47, sha256: "b".repeat(64) } },
      "test://host-platform",
    );
    expect(parsed.url).toBe(rawAsset.url);
    expect("gzip" in parsed).toBe(false);
  });
});
