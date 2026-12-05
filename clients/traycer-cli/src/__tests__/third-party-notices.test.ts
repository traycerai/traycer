import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const { thirdPartyNotices } = createRequire(import.meta.url)(
  "../../scripts/third-party-notices.cjs",
) as {
  readonly thirdPartyNotices: (
    metafile: { readonly inputs: Record<string, unknown> },
    cwd: string,
  ) => string;
};

const PROJECT_DIR = fileURLToPath(new URL("../..", import.meta.url));
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function writeTree(root: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text, "utf8");
  }
}

function manifest(name: string, version: string, license: string): string {
  return JSON.stringify({ name, version, license });
}

describe("thirdPartyNotices", () => {
  it("writes one section per bundled package, with its licence and notice texts", () => {
    const root = mkdtempSync(join(tmpdir(), "traycer-notices-"));
    roots.push(root);
    const nested = "node_modules/.bun/alpha@2/node_modules/alpha";
    writeTree(root, {
      "node_modules/zeta/package.json": manifest("zeta", "1.0.0", "GPL-2.0"),
      "node_modules/zeta/COPYING": "zeta copying\n",
      "node_modules/bare/package.json": manifest("bare", "3.0.0", "ISC"),
      "node_modules/alpha/package.json": manifest("alpha", "1.0.0", "MIT"),
      "node_modules/alpha/LICENSE": "alpha one licence\n",
      "node_modules/alpha/NOTICE": "alpha one notice\n",
      [`${nested}/package.json`]: manifest("alpha", "2.0.0", "MIT"),
      [`${nested}/license`]: "alpha two licence\n",
      "node_modules/@scope/pkg/package.json": manifest(
        "@scope/pkg",
        "0.1.0",
        "Apache-2.0",
      ),
      "node_modules/@scope/pkg/LICENSE.md": "scoped licence\n",
    });
    const inputs = [
      "node_modules/zeta/index.js",
      `${nested}/index.js`,
      "node_modules/bare/index.js",
      "node_modules/alpha/index.js",
      "node_modules/alpha/lib/other.js",
      "node_modules/@scope/pkg/dist/index.js",
      // This repository's own code.
      "src/index.ts",
    ];

    const notices = thirdPartyNotices(
      { inputs: Object.fromEntries(inputs.map((input) => [input, {}])) },
      root,
    );

    const rule = "-".repeat(72);
    const section = (title: string, ...texts: readonly string[]): string =>
      [rule, title, rule, ...texts].join("\n\n");
    expect(notices).toBe(
      `${[
        "This package bundles the following third-party software.",
        section("@scope/pkg@0.1.0 (Apache-2.0)", "scoped licence"),
        section("alpha@1.0.0 (MIT)", "alpha one licence", "alpha one notice"),
        section("alpha@2.0.0 (MIT)", "alpha two licence"),
        section(
          "bare@3.0.0 (ISC)",
          'This package ships no licence file; its package.json declares the licence "ISC".',
        ),
        section("zeta@1.0.0 (GPL-2.0)", "zeta copying"),
      ].join("\n\n")}\n`,
    );
  });
});

// Runs the real npm build, which rewrites the gitignored `dist-npm/`.
describe.skipIf(process.platform === "win32")("the npm package", () => {
  const distDir = join(PROJECT_DIR, "dist-npm");

  afterEach(() => {
    rmSync(distDir, { recursive: true, force: true });
  });

  it("publishes the bundle with the notices of the code it inlines", async () => {
    execFileSync("node", ["scripts/build-cli-npm.cjs"], {
      cwd: PROJECT_DIR,
      stdio: "pipe",
    });

    const [packed] = JSON.parse(
      execFileSync("npm", ["pack", "--dry-run", "--json"], {
        cwd: distDir,
        encoding: "utf8",
        stdio: "pipe",
      }),
    ) as [{ readonly files: ReadonlyArray<{ readonly path: string }> }];

    expect(packed.files.map((file) => file.path).sort()).toEqual([
      "README.md",
      "THIRD_PARTY_NOTICES.txt",
      "package.json",
      "traycer",
    ]);
    expect(
      await readFile(join(distDir, "THIRD_PARTY_NOTICES.txt"), "utf8"),
    ).toContain("@noble/post-quantum@");
  }, 60_000);
});
