import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  artifactMountPath,
  buildArtifactAddress,
  newMountId,
  parseArtifactAddress,
  setArtifactPages,
} from "../artifact-address";

const SCHEME = "traycer-artifact";
const MOUNT = "abcdef1234567890";
const ANDROID_SUFFIX = ".traycer-artifact.invalid";

function androidOrigin(artifactId: string, mountId: string): string {
  return `https://artifact-${artifactId}--${mountId}${ANDROID_SUFFIX}`;
}

describe("parseArtifactAddress", () => {
  it.each<
    [string, string, { artifactId: string; mountId: string; path: string }]
  >([
    [
      "a plain path",
      `${SCHEME}://artifact-myart123--${MOUNT}/assets/logo.png`,
      { artifactId: "myart123", mountId: MOUNT, path: "assets/logo.png" },
    ],
    [
      "no path at all",
      `${SCHEME}://artifact-myart123--${MOUNT}`,
      { artifactId: "myart123", mountId: MOUNT, path: "index.html" },
    ],
    [
      "a trailing slash only",
      `${SCHEME}://artifact-myart123--${MOUNT}/`,
      { artifactId: "myart123", mountId: MOUNT, path: "index.html" },
    ],
    [
      "a nested directory with a trailing slash",
      `${SCHEME}://artifact-myart123--${MOUNT}/site/subdir/`,
      {
        artifactId: "myart123",
        mountId: MOUNT,
        path: "site/subdir/index.html",
      },
    ],
    [
      "a percent-encoded space",
      `${SCHEME}://artifact-myart123--${MOUNT}/file%20name.txt`,
      { artifactId: "myart123", mountId: MOUNT, path: "file name.txt" },
    ],
    [
      "a trailing dot in a segment (not a dot-segment)",
      `${SCHEME}://artifact-myart123--${MOUNT}/foo.`,
      { artifactId: "myart123", mountId: MOUNT, path: "foo." },
    ],
    [
      "an underscore in the artifact id",
      `${SCHEME}://artifact-my_art_1--${MOUNT}/x`,
      { artifactId: "my_art_1", mountId: MOUNT, path: "x" },
    ],
    [
      "a query string and hash, both ignored",
      `${SCHEME}://artifact-myart123--${MOUNT}/x?y=1#z`,
      { artifactId: "myart123", mountId: MOUNT, path: "x" },
    ],
    [
      "unicode in the path",
      `${SCHEME}://artifact-myart123--${MOUNT}/caf%C3%A9.txt`,
      { artifactId: "myart123", mountId: MOUNT, path: "café.txt" },
    ],
  ])("parses %s", (_label, url, expected) => {
    expect(parseArtifactAddress(url)).toEqual(expected);
  });

  it("merges a percent-encoded slash into an extra segment after its one decode pass", () => {
    // Decoding happens once, before segment validation, so %2F is
    // indistinguishable from a literal "/" by the time isArtifactPath runs.
    expect(
      parseArtifactAddress(`${SCHEME}://artifact-myart123--${MOUNT}/a%2Fb.txt`),
    ).toEqual({ artifactId: "myart123", mountId: MOUNT, path: "a/b.txt" });
  });

  it.each<[string, string]>([
    [
      "a literal .. segment",
      `${SCHEME}://artifact-myart123--${MOUNT}/../secret`,
    ],
    [
      "a percent-encoded .. segment",
      `${SCHEME}://artifact-myart123--${MOUNT}/%2e%2e/secret`,
    ],
    ["a single . segment", `${SCHEME}://artifact-myart123--${MOUNT}/./foo`],
    [
      "a segment that merely starts with a dot",
      `${SCHEME}://artifact-myart123--${MOUNT}/a/.hidden`,
    ],
    ["a literal backslash", `${SCHEME}://artifact-myart123--${MOUNT}/foo\\bar`],
    [
      "a percent-encoded backslash",
      `${SCHEME}://artifact-myart123--${MOUNT}/foo%5Cbar`,
    ],
    [
      "an empty segment from a doubled slash",
      `${SCHEME}://artifact-myart123--${MOUNT}//foo`,
    ],
    [
      "a doubled trailing slash, which the index.html it gains must not hide",
      `${SCHEME}://artifact-myart123--${MOUNT}/site//`,
    ],
    [
      "a dot segment before a directory's trailing slash",
      `${SCHEME}://artifact-myart123--${MOUNT}/site/../`,
    ],
    ["malformed percent-encoding", `${SCHEME}://artifact-myart123--${MOUNT}/%`],
    ["an uppercase artifact id", `${SCHEME}://artifact-MyArt123--${MOUNT}/x`],
    ["an uppercase mount id", `${SCHEME}://artifact-myart123--ABCDEF/x`],
    ["a missing artifact- prefix", `${SCHEME}://myart123--${MOUNT}/x`],
    ["no -- delimiter at all", `${SCHEME}://artifact-onlyonepiece/x`],
    [
      "an empty artifact id before the delimiter",
      `${SCHEME}://artifact---${MOUNT}/x`,
    ],
    [
      "an empty mount id after the delimiter",
      `${SCHEME}://artifact-myart123--/x`,
    ],
    ["not this scheme's shape at all", "not-a-url"],
    ["a totally different scheme shape", "https://example.com/x"],
  ])("refuses %s", (_label, url) => {
    expect(parseArtifactAddress(url)).toBeNull();
  });

  it("splits the host at the LAST -- so a hyphenated artifact id round-trips", () => {
    const url = buildArtifactAddress({
      origin: `${SCHEME}://artifact-foo--bar--${MOUNT}`,
      artifactId: "foo--bar",
      mountId: MOUNT,
      treePath: "",
      path: "x.txt",
    });
    expect(parseArtifactAddress(url)).toEqual({
      artifactId: "foo--bar",
      mountId: MOUNT,
      path: "x.txt",
    });
  });

  it("recovers an artifact id ending in a hyphen right before the delimiter", () => {
    // Host reads "artifact-foo---<mount>": three hyphens in a row. Only the
    // LAST "--" can be the delimiter, because the mount id itself never
    // contains a hyphen, so greedily picking it from the right is the only
    // split that leaves a well-formed mount id.
    const url = buildArtifactAddress({
      origin: `${SCHEME}://artifact-foo---${MOUNT}`,
      artifactId: "foo-",
      mountId: MOUNT,
      treePath: "",
      path: "x.txt",
    });
    expect(parseArtifactAddress(url)).toEqual({
      artifactId: "foo-",
      mountId: MOUNT,
      path: "x.txt",
    });
  });

  describe("the Android reserved https form", () => {
    it("parses the canonical lowercase suffix", () => {
      expect(parseArtifactAddress(androidOrigin("myart123", MOUNT))).toEqual({
        artifactId: "myart123",
        mountId: MOUNT,
        path: "index.html",
      });
      expect(
        parseArtifactAddress(
          `${androidOrigin("myart123", MOUNT)}/assets/logo.png`,
        ),
      ).toEqual({
        artifactId: "myart123",
        mountId: MOUNT,
        path: "assets/logo.png",
      });
    });

    it.each<[string, string]>([
      [
        "an uppercase suffix - the parser is strict lowercase only",
        `https://artifact-myart123--${MOUNT}.TRAYCER-ARTIFACT.INVALID`,
      ],
      [
        "an uppercase https scheme",
        `HTTPS://artifact-myart123--${MOUNT}${ANDROID_SUFFIX}`,
      ],
      [
        "a trailing dot after the reserved suffix",
        `https://artifact-myart123--${MOUNT}${ANDROID_SUFFIX}.`,
      ],
      [
        "embedded credentials before the host",
        `https://user:pass@artifact-myart123--${MOUNT}${ANDROID_SUFFIX}`,
      ],
      [
        "a port after the reserved suffix",
        `https://artifact-myart123--${MOUNT}${ANDROID_SUFFIX}:8443`,
      ],
      [
        "a lookalike suffix missing its leading dot",
        `https://artifact-myart123--${MOUNT}eviltraycer-artifact.invalid`,
      ],
      [
        "a lookalike suffix as a sub-path rather than the host",
        `https://artifact-myart123--${MOUNT}.invalid${ANDROID_SUFFIX}`,
      ],
      [
        "a plain http scheme, never https-reserved",
        `http://artifact-myart123--${MOUNT}${ANDROID_SUFFIX}`,
      ],
    ])("refuses %s", (_label, url) => {
      expect(parseArtifactAddress(url)).toBeNull();
    });
  });

  describe("scheme admission", () => {
    it.each<[string, string]>([
      [
        "an uppercase custom scheme",
        `TRAYCER-ARTIFACT://artifact-myart123--${MOUNT}/x`,
      ],
      [
        "a scheme that is neither custom scheme nor https",
        `ftp://artifact-myart123--${MOUNT}/x`,
      ],
      [
        "a custom scheme that merely resembles a reserved one",
        `traycer-artifact2://artifact-myart123--${MOUNT}/x`,
      ],
    ])("refuses %s", (_label, url) => {
      expect(parseArtifactAddress(url)).toBeNull();
    });

    it.each<[string, string, string]>([
      ["a page", `/m/${MOUNT}/boards/home.html`, "boards/home.html"],
      ["the mount alone", `/m/${MOUNT}`, "index.html"],
      ["a folder", `/m/${MOUNT}/docs/`, "docs/index.html"],
    ])(
      "reads the mount from the path of a desktop site shared by an artifact's mounts: %s",
      (_label, suffix, path) => {
        expect(
          parseArtifactAddress(`traycer-sandbox://artifact-myart123${suffix}`),
        ).toEqual({ artifactId: "myart123", mountId: MOUNT, path });
      },
    );

    it.each<[string, string]>([
      [
        "a shared site with no mount in the path",
        "traycer-sandbox://artifact-myart123/boards/home.html",
      ],
      [
        "a dot segment after the mount",
        `traycer-sandbox://artifact-myart123/m/${MOUNT}/../home.html`,
      ],
      [
        "a mount in the path on the iOS scheme",
        `traycer-artifact://artifact-myart123/m/${MOUNT}/x`,
      ],
      [
        "a mount in the path on the Android host",
        `https://artifact-myart123${ANDROID_SUFFIX}/m/${MOUNT}/x`,
      ],
    ])("refuses %s", (_label, url) => {
      expect(parseArtifactAddress(url)).toBeNull();
    });

    it("admits both reserved custom schemes", () => {
      expect(
        parseArtifactAddress(`traycer-sandbox://artifact-myart123--${MOUNT}/x`),
      ).toEqual({ artifactId: "myart123", mountId: MOUNT, path: "x" });
      expect(
        parseArtifactAddress(
          `traycer-artifact://artifact-myart123--${MOUNT}/x`,
        ),
      ).toEqual({ artifactId: "myart123", mountId: MOUNT, path: "x" });
    });
  });
});

describe("buildArtifactAddress", () => {
  it("defaults an empty path to index.html", () => {
    const url = buildArtifactAddress({
      origin: `${SCHEME}://artifact-myart123--${MOUNT}`,
      artifactId: "myart123",
      mountId: MOUNT,
      treePath: "",
      path: "",
    });
    expect(url.endsWith("/index.html")).toBe(true);
    expect(parseArtifactAddress(url)?.path).toBe("index.html");
  });

  it("builds the Android https address from the matching reserved origin, and it round-trips", () => {
    const origin = androidOrigin("myart123", MOUNT);
    const url = buildArtifactAddress({
      origin,
      artifactId: "myart123",
      mountId: MOUNT,
      treePath: "",
      path: "report.html",
    });
    expect(url).toBe(`${origin}/report.html`);
    expect(parseArtifactAddress(url)).toEqual({
      artifactId: "myart123",
      mountId: MOUNT,
      path: "report.html",
    });
  });

  it("puts the mount in the path when the origin names only the artifact, so two mounts share a site", () => {
    const origin = "traycer-sandbox://artifact-myart123";
    const other = newMountId();
    const url = buildArtifactAddress({
      origin,
      artifactId: "myart123",
      mountId: MOUNT,
      treePath: "",
      path: "boards/home.html",
    });
    expect(url).toBe(`${origin}/m/${MOUNT}/boards/home.html`);
    expect(parseArtifactAddress(url)).toEqual({
      artifactId: "myart123",
      mountId: MOUNT,
      path: "boards/home.html",
    });
    const sibling = buildArtifactAddress({
      origin,
      artifactId: "myart123",
      mountId: other,
      treePath: "",
      path: "boards/home.html",
    });
    expect(new URL(sibling).host).toBe(new URL(url).host);
    expect(parseArtifactAddress(sibling)?.mountId).toBe(other);
    // A parent reference stays inside the mount; the artifact's files are
    // reached through the page's own mount, never around it.
    expect(
      parseArtifactAddress(new URL("../assets/app.css", url).href),
    ).toEqual({
      artifactId: "myart123",
      mountId: MOUNT,
      path: "assets/app.css",
    });
  });

  it("throws when a shared site's origin names another artifact", () => {
    expect(() =>
      buildArtifactAddress({
        origin: "traycer-sandbox://artifact-otherart",
        artifactId: "myart123",
        mountId: MOUNT,
        treePath: "",
        path: "x",
      }),
    ).toThrow();
  });

  it("throws when the origin's own artifactId/mountId do not match the given fields", () => {
    const mismatchedId = `${SCHEME}://artifact-otherart--${MOUNT}`;
    expect(() =>
      buildArtifactAddress({
        origin: mismatchedId,
        artifactId: "myart123",
        mountId: MOUNT,
        treePath: "",
        path: "x",
      }),
    ).toThrow();

    const mismatchedMount = `${SCHEME}://artifact-myart123--${newMountId()}`;
    expect(() =>
      buildArtifactAddress({
        origin: mismatchedMount,
        artifactId: "myart123",
        mountId: MOUNT,
        treePath: "",
        path: "x",
      }),
    ).toThrow();
  });

  it("throws when the origin itself is not a bare scheme://authority (an extra path, query or hash)", () => {
    const bare = `${SCHEME}://artifact-myart123--${MOUNT}`;
    for (const origin of [
      `${bare}/`,
      `${bare}/extra`,
      `${bare}?x=1`,
      `${bare}#frag`,
    ]) {
      expect(() =>
        buildArtifactAddress({
          origin,
          artifactId: "myart123",
          mountId: MOUNT,
          treePath: "",
          path: "x",
        }),
      ).toThrow();
    }
  });

  it("throws when the origin does not parse as any reserved address at all", () => {
    expect(() =>
      buildArtifactAddress({
        origin: "https://example.com",
        artifactId: "myart123",
        mountId: MOUNT,
        treePath: "",
        path: "x",
      }),
    ).toThrow();
  });

  it.each<[string, string, string, string]>([
    ["an uppercase artifact id", "MyArt123", MOUNT, "x"],
    ["an uppercase mount id", "myart123", "ABCDEF", "x"],
  ])(
    "throws instead of lowercasing %s",
    (_label, artifactId, mountId, path) => {
      expect(() =>
        buildArtifactAddress({
          origin: `${SCHEME}://artifact-${artifactId}--${mountId}`,
          artifactId,
          mountId,
          treePath: "",
          path,
        }),
      ).toThrow();
    },
  );

  it.each<[string, string]>([
    ["a .. segment", "../secret"],
    ["a leading-dot segment", ".hidden"],
    ["a backslash", "foo\\bar"],
    ["an empty segment", "a//b"],
  ])("throws on %s in the path", (_label, path) => {
    expect(() =>
      buildArtifactAddress({
        origin: `${SCHEME}://artifact-myart123--${MOUNT}`,
        artifactId: "myart123",
        mountId: MOUNT,
        treePath: "",
        path,
      }),
    ).toThrow();
  });

  it.each<[string, string]>([
    ["a space", "a file.txt"],
    ["a hash", "a#b"],
    ["a question mark", "a?b"],
    ["unicode", "café.txt"],
  ])("round-trips a path that needs percent-encoding: %s", (_label, path) => {
    const url = buildArtifactAddress({
      origin: `${SCHEME}://artifact-myart123--${MOUNT}`,
      artifactId: "myart123",
      mountId: MOUNT,
      treePath: "",
      path,
    });
    expect(parseArtifactAddress(url)).toEqual({
      artifactId: "myart123",
      mountId: MOUNT,
      path,
    });
  });
});

describe("artifactMountPath", () => {
  it("is the path that names the mount on a site the artifact's mounts share", () => {
    expect(
      artifactMountPath(
        `traycer-sandbox://artifact-myart123/m/${MOUNT}/site/index.html?tab=2`,
      ),
    ).toBe(`/m/${MOUNT}`);
  });

  it.each<[string, string]>([
    [
      "the iOS host names the mount",
      `${SCHEME}://artifact-myart123--${MOUNT}/site/index.html`,
    ],
    [
      "the Android host names the mount",
      `${androidOrigin("myart123", MOUNT)}/site/index.html`,
    ],
    [
      // The tree may hold a folder called `m`; under a host that names the
      // mount it is only that.
      "a host that names the mount serves a tree path beginning /m/",
      `traycer-sandbox://artifact-myart123--${MOUNT}/m/${MOUNT}/index.html`,
    ],
    ["the URL is no artifact address", "https://example.com/m/abc/x.html"],
  ])("is empty where %s", (_label, url) => {
    expect(artifactMountPath(url)).toBe("");
  });
});

describe("buildArtifactAddress — tree paths", () => {
  it("joins a non-empty tree path in front of the artifact-relative path", () => {
    const url = buildArtifactAddress({
      origin: `${SCHEME}://artifact-myart123--${MOUNT}`,
      artifactId: "myart123",
      mountId: MOUNT,
      treePath: "parent/report",
      path: "index.html",
    });
    expect(parseArtifactAddress(url)).toEqual({
      artifactId: "myart123",
      mountId: MOUNT,
      path: "parent/report/index.html",
    });
  });

  it("defaults an empty path to index.html even under a non-empty tree path", () => {
    const url = buildArtifactAddress({
      origin: `${SCHEME}://artifact-myart123--${MOUNT}`,
      artifactId: "myart123",
      mountId: MOUNT,
      treePath: "parent/report",
      path: "",
    });
    expect(url.endsWith("/parent/report/index.html")).toBe(true);
    expect(parseArtifactAddress(url)?.path).toBe("parent/report/index.html");
  });

  it.each<[string, string]>([
    ["a .. segment", "../escape"],
    ["a leading-dot segment", ".hidden"],
    ["a backslash", "foo\\bar"],
    ["an empty segment", "a//b"],
  ])("throws on %s in the tree path", (_label, treePath) => {
    expect(() =>
      buildArtifactAddress({
        origin: `${SCHEME}://artifact-myart123--${MOUNT}`,
        artifactId: "myart123",
        mountId: MOUNT,
        treePath,
        path: "x",
      }),
    ).toThrow();
  });

  it("resolves a sibling tree path via ordinary relative URL resolution", () => {
    const entryUrl = buildArtifactAddress({
      origin: `${SCHEME}://artifact-myart123--${MOUNT}`,
      artifactId: "myart123",
      mountId: MOUNT,
      treePath: "parent/report",
      path: "index.html",
    });
    const siblingUrl = new URL("../other/clip.mp4", entryUrl).href;
    expect(parseArtifactAddress(siblingUrl)).toEqual({
      artifactId: "myart123",
      mountId: MOUNT,
      path: "parent/other/clip.mp4",
    });
  });

  it("resolves a sibling tree path the same way under the Android https origin", () => {
    const origin = androidOrigin("myart123", MOUNT);
    const entryUrl = buildArtifactAddress({
      origin,
      artifactId: "myart123",
      mountId: MOUNT,
      treePath: "parent/report",
      path: "index.html",
    });
    const siblingUrl = new URL("../other/clip.mp4", entryUrl).href;
    expect(parseArtifactAddress(siblingUrl)).toEqual({
      artifactId: "myart123",
      mountId: MOUNT,
      path: "parent/other/clip.mp4",
    });
  });
});

describe("newMountId", () => {
  it("returns a lowercase alphanumeric id of at least 16 characters", () => {
    const id = newMountId();
    expect(id.length).toBeGreaterThanOrEqual(16);
    expect(id).toMatch(/^[a-z0-9]+$/);
  });

  it("is usable directly as a valid mount id", () => {
    const mountId = newMountId();
    const url = buildArtifactAddress({
      origin: `${SCHEME}://artifact-myart123--${mountId}`,
      artifactId: "myart123",
      mountId,
      treePath: "",
      path: "x",
    });
    expect(parseArtifactAddress(url)).not.toBeNull();
  });

  it("returns a different id on each call", () => {
    expect(newMountId()).not.toBe(newMountId());
  });
});

describe("the pages site's web form", () => {
  const HEX = "0123456789abcdef";
  // The length of a UUID, the longest id that has to fit.
  const ARTIFACT = "1b4e28ba-2fa1-11d2-883f-0016d3cca427";
  const origin = `https://artifact-${ARTIFACT}-${HEX}.pages.test:8443`;

  beforeEach(() => {
    setArtifactPages("https://*.pages.test:8443");
  });
  afterEach(() => {
    setArtifactPages(null);
  });

  it("reads back to the same artifact, mount and path, the mount in the path", () => {
    const url = buildArtifactAddress({
      origin,
      artifactId: ARTIFACT,
      mountId: MOUNT,
      treePath: "parent/report",
      path: "index.html",
    });

    expect(url).toBe(`${origin}/m/${MOUNT}/parent/report/index.html`);
    expect(parseArtifactAddress(url)).toEqual({
      artifactId: ARTIFACT,
      mountId: MOUNT,
      path: "parent/report/index.html",
    });
    expect(artifactMountPath(url)).toBe(`/m/${MOUNT}`);
  });

  it("keeps staging's and production's names apart in one domain", () => {
    const at = (domain: string) =>
      parseArtifactAddress(`https://artifact-a1-${HEX}.${domain}/m/${MOUNT}/x`);
    const parsed = { artifactId: "a1", mountId: MOUNT, path: "x" };

    setArtifactPages("https://*.dev.traycerusercontent.com");
    expect(at("dev.traycerusercontent.com")).toEqual(parsed);
    expect(at("traycerusercontent.com")).toBeNull();

    setArtifactPages("https://*.traycerusercontent.com");
    expect(at("traycerusercontent.com")).toEqual(parsed);
    expect(at("dev.traycerusercontent.com")).toBeNull();
  });

  it("leaves Android's form readable", () => {
    expect(
      parseArtifactAddress(`${androidOrigin("myart123", MOUNT)}/x`),
    ).toEqual({ artifactId: "myart123", mountId: MOUNT, path: "x" });
  });

  it("refuses an artifact id that does not fit a host name", () => {
    // 64 characters with its frame: one over.
    const artifactId = `${ARTIFACT}ab`;
    expect(() =>
      buildArtifactAddress({
        origin: `https://artifact-${artifactId}-${HEX}.pages.test:8443`,
        artifactId,
        mountId: MOUNT,
        treePath: "",
        path: "x",
      }),
    ).toThrow();
  });

  it.each<[string, string]>([
    ["another https site", `https://artifact-a1-${HEX}.example.com:8443`],
    ["another port", `https://artifact-a1-${HEX}.pages.test:9000`],
    ["no port", `https://artifact-a1-${HEX}.pages.test`],
    ["another scheme", `http://artifact-a1-${HEX}.pages.test:8443`],
    ["a name with no random part", "https://artifact-a1.pages.test:8443"],
    ["a short random part", "https://artifact-a1-0123.pages.test:8443"],
    [
      "a name one label further down",
      `https://artifact-a1-${HEX}.x.pages.test:8443`,
    ],
  ])("is not %s", (_label, other) => {
    expect(parseArtifactAddress(`${other}/m/${MOUNT}/x`)).toBeNull();
  });

  it("is unknown with no pattern set", () => {
    setArtifactPages(null);
    expect(parseArtifactAddress(`${origin}/m/${MOUNT}/x`)).toBeNull();
  });

  it.each([
    "https://pages.test",
    "https://*.pages.test/path",
    "ftp://*.pages.test",
  ])("refuses the pattern %s", (pattern) => {
    expect(() => setArtifactPages(pattern)).toThrow();
  });
});
