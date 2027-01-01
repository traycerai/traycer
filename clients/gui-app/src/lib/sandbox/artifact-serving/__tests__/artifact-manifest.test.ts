import { describe, expect, it } from "vitest";
import {
  artifactManifestsEqual,
  resolveManifestPath,
  type ArtifactManifest,
  type ArtifactManifestEntry,
} from "../artifact-manifest";

function entry(
  overrides: Partial<ArtifactManifestEntry>,
): ArtifactManifestEntry {
  return {
    sha256: "sha-1",
    byteLength: 10,
    mediaType: "text/plain",
    status: "published",
    ...overrides,
  };
}

describe("resolveManifestPath", () => {
  it("returns the entry for a path that is present", () => {
    const target = entry({});
    const manifest: ArtifactManifest = { files: { "index.html": target } };
    expect(resolveManifestPath(manifest, "index.html")).toBe(target);
  });

  it("returns null for a path that is simply absent", () => {
    const manifest: ArtifactManifest = { files: { "index.html": entry({}) } };
    expect(resolveManifestPath(manifest, "missing.txt")).toBeNull();
  });

  it("returns null for every manifest's empty files map", () => {
    const manifest: ArtifactManifest = { files: {} };
    expect(resolveManifestPath(manifest, "index.html")).toBeNull();
  });

  it.each([
    "toString",
    "constructor",
    "valueOf",
    "hasOwnProperty",
    "__proto__",
  ])(
    "misses %s when it is only inherited from Object.prototype, never an own key",
    (name) => {
      const manifest: ArtifactManifest = { files: { "index.html": entry({}) } };
      expect(resolveManifestPath(manifest, name)).toBeNull();
    },
  );

  it("still hits a path that happens to share a name with an Object.prototype member, once it is a real own key", () => {
    const target = entry({ sha256: "sha-shadow" });
    const manifest: ArtifactManifest = { files: { toString: target } };
    expect(resolveManifestPath(manifest, "toString")).toBe(target);
  });

  it.each(["", "../secret", ".hidden", "a/../b", "a\\b"])(
    "refuses the syntactically invalid path %j even when the manifest happens to hold that exact key",
    (badPath) => {
      const manifest: ArtifactManifest = {
        files: { [badPath]: entry({}) },
      };
      expect(resolveManifestPath(manifest, badPath)).toBeNull();
    },
  );
});

describe("artifactManifestsEqual", () => {
  const STAMP_SHA = "a".repeat(64);
  const HEAD_SHA = "b".repeat(64);
  const FILES_A: ArtifactManifest = {
    files: {
      "index.html": {
        sha256: STAMP_SHA,
        byteLength: 100,
        mediaType: "text/html",
      },
    },
  };
  const FILES_A_SAME_CONTENT: ArtifactManifest = {
    files: {
      "index.html": {
        sha256: STAMP_SHA,
        byteLength: 100,
        mediaType: "text/html",
      },
    },
  };
  // Differs from FILES_A in sha256 alone: same path, length, type and count.
  const FILES_B: ArtifactManifest = {
    files: {
      "index.html": {
        sha256: HEAD_SHA,
        byteLength: 100,
        mediaType: "text/html",
      },
    },
  };

  it("is true for the same reference", () => {
    expect(artifactManifestsEqual(FILES_A, FILES_A)).toBe(true);
  });

  it("is true for both null", () => {
    expect(artifactManifestsEqual(null, null)).toBe(true);
  });

  it("is false when only one side is null", () => {
    expect(artifactManifestsEqual(FILES_A, null)).toBe(false);
    expect(artifactManifestsEqual(null, FILES_A)).toBe(false);
  });

  it("is true for distinct objects with identical file content", () => {
    expect(artifactManifestsEqual(FILES_A, FILES_A_SAME_CONTENT)).toBe(true);
  });

  it("is false when a file's sha256 differs", () => {
    expect(artifactManifestsEqual(FILES_A, FILES_B)).toBe(false);
  });

  it("is false when the file counts differ", () => {
    const withExtra: ArtifactManifest = {
      files: {
        ...FILES_A.files,
        "extra.css": {
          sha256: HEAD_SHA,
          byteLength: 10,
          mediaType: "text/css",
        },
      },
    };
    expect(artifactManifestsEqual(FILES_A, withExtra)).toBe(false);
  });

  it("is false when the same number of files names different paths", () => {
    const renamed: ArtifactManifest = {
      files: {
        "renamed.html": {
          sha256: STAMP_SHA,
          byteLength: 100,
          mediaType: "text/html",
        },
      },
    };
    expect(artifactManifestsEqual(FILES_A, renamed)).toBe(false);
  });
});
