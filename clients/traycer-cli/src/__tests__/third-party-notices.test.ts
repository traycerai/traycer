import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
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
    metafile: {
      readonly outputs: Record<
        string,
        {
          readonly inputs: Record<string, { readonly bytesInOutput: number }>;
        }
      >;
    },
    cwd: string,
  ) => string;
};

const PROJECT_DIR = fileURLToPath(new URL("../..", import.meta.url));
const REPO_ROOT = join(PROJECT_DIR, "../..");
const roots: string[] = [];

function tempRoot(): string {
  // Real path: esbuild writes metafile inputs relative to it.
  const root = realpathSync(mkdtempSync(join(tmpdir(), "traycer-notices-")));
  roots.push(root);
  return root;
}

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
    const root = tempRoot();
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
      "node_modules/dropped/package.json": manifest("dropped", "1.0.0", "MIT"),
    });
    const contributing = [
      "node_modules/zeta/index.js",
      `${nested}/index.js`,
      // One of bare's two inputs contributes, as does the other package's.
      "node_modules/bare/index.js",
      "node_modules/alpha/index.js",
      "node_modules/alpha/lib/other.js",
      "node_modules/@scope/pkg/dist/index.js",
      // This repository's own code.
      "src/index.ts",
    ];
    const emptied = [
      "node_modules/bare/unused.js",
      "node_modules/dropped/index.js",
    ];

    const notices = thirdPartyNotices(
      {
        outputs: {
          "out.js": {
            inputs: Object.fromEntries([
              ...contributing.map((input) => [input, { bytesInOutput: 10 }]),
              ...emptied.map((input) => [input, { bytesInOutput: 0 }]),
            ]),
          },
        },
      },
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

describe("thirdPartyNotices over a real bundle", () => {
  it("lists only the package whose code is emitted", () => {
    const root = tempRoot();
    const library = (name: string): Record<string, string> => ({
      [`node_modules/${name}/package.json`]: JSON.stringify({
        name,
        version: "1.0.0",
        license: "MIT",
        sideEffects: false,
      }),
      [`node_modules/${name}/index.js`]: `export const ${name} = "${name}";\n`,
    });
    writeTree(root, {
      ...library("kept"),
      ...library("shaken"),
      "entry.js":
        'import { kept } from "kept";\nimport { shaken } from "shaken";\nconsole.log(kept);\n',
    });
    const { buildSync } = createRequire(import.meta.url)(
      "esbuild",
    ) as typeof import("esbuild");

    const { metafile } = buildSync({
      absWorkingDir: root,
      entryPoints: ["entry.js"],
      bundle: true,
      format: "esm",
      outfile: "out.js",
      write: false,
      metafile: true,
    });
    const notices = thirdPartyNotices(metafile, root);

    expect(Object.keys(metafile.inputs)).toContain(
      "node_modules/shaken/index.js",
    );
    expect(notices).toContain("kept@1.0.0");
    expect(notices).not.toContain("shaken@");
  });
});

// Every file under `dir` with its bytes, or null when there is no `dir`.
function snapshot(dir: string): ReadonlyArray<readonly string[]> | null {
  if (!existsSync(dir)) return null;
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort()
    .map((path) => [path, readFileSync(path).toString("base64")]);
}

// The real builder, in a copy of the CLI workspace: it writes `dist-npm/`
// beside itself, and the worktree's own must stay as it is.
function cliCopy(): string {
  const root = tempRoot();
  const projectDir = join(root, "clients", "traycer-cli");
  mkdirSync(projectDir, { recursive: true });
  for (const name of [
    "src",
    "scripts",
    "package.json",
    "tsconfig.json",
    "README.md",
  ]) {
    cpSync(join(PROJECT_DIR, name), join(projectDir, name), {
      recursive: true,
      filter: (source) => !source.includes("__tests__"),
    });
  }
  for (const path of [
    "node_modules",
    "protocol",
    "clients/shared",
    "clients/traycer-cli/node_modules",
  ]) {
    symlinkSync(join(REPO_ROOT, path), join(root, path));
  }
  return projectDir;
}

describe.skipIf(process.platform === "win32")("the npm package", () => {
  it("tags errors and transactions with the packaged version and ignores the shell release", () => {
    const cwd = cliCopy();
    const version = "1.2.3-rc.4";
    execFileSync(process.execPath, ["scripts/build-cli-npm.cjs"], {
      cwd,
      stdio: "pipe",
      env: {
        ...process.env,
        TRAYCER_CLI_VERSION: version,
        TRAYCER_CLI_SENTRY_DSN: "http://public@127.0.0.1:1/1",
      },
    });

    // Loading the built bin without a CLI argv starts its real client without
    // parsing a command. Capture the final envelopes before any HTTP request.
    const probe = `
      require("./dist-npm/traycer");
      const sdk = require("@sentry/node");
      const client = sdk.getClient();
      const reports = {};
      client.getTransport().send = async ([, items]) => {
        for (const [{ type }, payload] of items) {
          if (type === "event" || type === "transaction") {
            reports[type] = { version: payload.tags?.cli_version, release: payload.release };
          }
        }
        return { statusCode: 200 };
      };
      sdk.captureException(new Error("test error"));
      sdk.captureEvent({type: "transaction", transaction: "test", start_timestamp: 1, timestamp: 2, spans: []});
      sdk.close(3000).then(() => console.log(JSON.stringify(reports)));
    `;
    const output = execFileSync(process.execPath, ["-e", probe], {
      cwd,
      encoding: "utf8",
      stdio: "pipe",
      env: {
        ...process.env,
        TRAYCER_SANDBOX: "0",
        TRAYCER_CLI_VERSION: "9.9.9",
        SENTRY_RELEASE: "ambient-release",
      },
    });
    expect(JSON.parse(output)).toEqual({
      event: { version },
      transaction: { version },
    });
  }, 60000);

  it("publishes the bundle with the notices of the code it inlines", async () => {
    const worktreeDist = join(PROJECT_DIR, "dist-npm");
    const before = snapshot(worktreeDist);
    const projectDir = cliCopy();
    const distDir = join(projectDir, "dist-npm");

    execFileSync("node", ["scripts/build-cli-npm.cjs"], {
      cwd: projectDir,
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
    expect(snapshot(worktreeDist)).toEqual(before);
  }, 60_000);
});
