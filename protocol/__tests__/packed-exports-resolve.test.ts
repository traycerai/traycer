import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Packs `@traycer/protocol` into a temporary folder and resolves every
 * exported subpath from a consumer outside the workspace, through Node ESM.
 * `dist` is stubbed from the sources the build tsconfig compiles (a real
 * compile is the pack's `prepack`, not a test's job); what is under test is
 * that the packed manifest and the packed files agree.
 */

const PACKAGE_DIR = path.resolve(__dirname, "..");
const SOURCE_ONLY_EXPORTS = [
  "./host-transport/__tests__/chunk-reassembler-conformance",
];
const PACKAGE_NAME = "@traycer/protocol";

interface Manifest {
  exports: Record<string, string | { import: string; types: string }>;
  publishConfig: { exports: Record<string, { import: string; types: string }> };
  scripts: Record<string, string>;
}

function readManifest(dir: string): Manifest {
  return JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8"));
}

function listFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)))
    .map((file) => file.split(path.sep).join("/"));
}

/** Writes the `.js` and `.d.ts` the build emits for each compiled source. */
function stubDist(stagingDir: string): void {
  const build = JSON.parse(
    readFileSync(path.join(PACKAGE_DIR, "tsconfig.build.json"), "utf8"),
  ) as { include: string[] };
  for (const root of build.include) {
    for (const file of listFiles(path.join(PACKAGE_DIR, root))) {
      if (!file.endsWith(".ts") || file.endsWith(".d.ts")) continue;
      if (/(^|\/)(__tests__|__fixtures__)\//.test(file)) continue;
      if (file.endsWith(".test.ts")) continue;
      const stem = path.join(stagingDir, "dist", root, file.slice(0, -3));
      mkdirSync(path.dirname(stem), { recursive: true });
      writeFileSync(`${stem}.js`, "export {};\n");
      writeFileSync(`${stem}.d.ts`, "export {};\n");
    }
  }
}

const pack = (dir: string, outDir: string): string => {
  const run = spawnSync(
    "bun",
    ["pm", "pack", "--ignore-scripts", "--quiet", "--destination", outDir],
    { cwd: dir, encoding: "utf8" },
  );
  expect(run.status, run.stderr).toBe(0);
  return path.join(outDir, readdirSync(outDir)[0]);
};

function extractIntoConsumer(tarball: string, consumerDir: string): string {
  const installed = path.join(consumerDir, "node_modules", PACKAGE_NAME);
  mkdirSync(installed, { recursive: true });
  const run = spawnSync(
    "tar",
    ["-xzf", tarball, "-C", installed, "--strip-components=1"],
    { encoding: "utf8" },
  );
  expect(run.status, run.stderr).toBe(0);
  writeFileSync(path.join(consumerDir, "package.json"), '{"type":"module"}');
  return installed;
}

/** Every subpath a consumer can import: explicit keys, and each file a wildcard reaches. */
function consumerSubpaths(installed: string): string[] {
  const { exports } = readManifest(installed);
  const files = listFiles(installed);
  return Object.entries(exports).flatMap(([key, target]) => {
    const importTarget = typeof target === "string" ? target : target.import;
    if (!key.includes("*")) return [key];
    const [head, tail] = importTarget.slice(2).split("*");
    return files
      .filter((file) => file.startsWith(head) && file.endsWith(tail))
      .map((file) =>
        key.replace("*", file.slice(head.length, file.length - tail.length)),
      );
  });
}

/** Imports each subpath from the consumer; returns those that failed. */
function failedImports(consumerDir: string, subpaths: string[]): string[] {
  const entry = path.join(consumerDir, "import-all.mjs");
  writeFileSync(
    entry,
    `const failed = [];
for (const subpath of ${JSON.stringify(subpaths)}) {
  try {
    await import(${JSON.stringify(PACKAGE_NAME)} + subpath.slice(1));
  } catch {
    failed.push(subpath);
  }
}
console.log(JSON.stringify(failed));
`,
  );
  const run = spawnSync(process.execPath, [entry], {
    cwd: consumerDir,
    encoding: "utf8",
  });
  expect(run.status, run.stderr).toBe(0);
  return JSON.parse(run.stdout);
}

describe("a packed @traycer/protocol", () => {
  let workDir: string;
  let packed: { installed: string; consumerDir: string; subpaths: string[] };
  let unpatched: { consumerDir: string; subpaths: string[] };

  const stage = (name: string, patch: boolean) => {
    const stagingDir = path.join(workDir, name, "package");
    mkdirSync(stagingDir, { recursive: true });
    // `catalog:` specifiers resolve only inside the workspace; the pack
    // under test is about `exports` and `files`, not dependencies.
    const manifest: Record<string, unknown> = { ...readManifest(PACKAGE_DIR) };
    delete manifest.dependencies;
    delete manifest.devDependencies;
    writeFileSync(
      path.join(stagingDir, "package.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
    );
    writeFileSync(path.join(stagingDir, "README.md"), "# staged\n");
    stubDist(stagingDir);
    if (patch) {
      const run = spawnSync(
        process.execPath,
        [
          path.join(PACKAGE_DIR, "scripts", "pack-manifest.cjs"),
          "apply",
          stagingDir,
        ],
        { encoding: "utf8" },
      );
      expect(run.status, run.stderr).toBe(0);
    }
    const tarball = pack(stagingDir, path.join(workDir, name, "out"));
    const consumerDir = path.join(workDir, name, "consumer");
    return {
      installed: extractIntoConsumer(tarball, consumerDir),
      consumerDir,
    };
  };

  beforeAll(() => {
    workDir = mkdtempSync(path.join(tmpdir(), "protocol-pack-"));
    const withApply = stage("with-apply", true);
    packed = {
      ...withApply,
      subpaths: consumerSubpaths(withApply.installed),
    };
    // The same pack without the manifest step: the fault this guards against.
    const withoutApply = stage("without-apply", false);
    unpatched = {
      consumerDir: withoutApply.consumerDir,
      subpaths: Object.keys(
        readManifest(PACKAGE_DIR).publishConfig.exports,
      ).filter((key) => !key.includes("*")),
    };
  });

  afterAll(() => rmSync(workDir, { recursive: true, force: true }));

  it("resolves every exported subpath, and every file a wildcard reaches, through Node ESM", () => {
    expect(packed.subpaths.length).toBeGreaterThan(
      Object.keys(readManifest(packed.installed).exports).length,
    );
    const unreached = Object.keys(readManifest(packed.installed).exports)
      .filter((key) => key.includes("*"))
      .filter((key) => {
        const [head] = key.split("*");
        return !packed.subpaths.some((subpath) => subpath.startsWith(head));
      });
    expect(unreached).toEqual([]);
    expect(failedImports(packed.consumerDir, packed.subpaths)).toEqual([]);
  });

  it("ships a declaration file for each subpath it exports", () => {
    const { exports } = readManifest(packed.installed);
    const files = new Set(listFiles(packed.installed));
    const missing = Object.entries(exports)
      .filter(([key]) => !key.includes("*"))
      .map(([key, target]) => [key, target as { types: string }] as const)
      .filter(([, target]) => !files.has(target.types.slice(2)))
      .map(([key]) => key);
    expect(missing).toEqual([]);
  });

  it("fails every subpath when the tarball keeps the source exports", () => {
    expect(failedImports(unpatched.consumerDir, unpatched.subpaths)).toEqual(
      unpatched.subpaths,
    );
  });

  it("drops only the test helper from the exports it packs", () => {
    const { exports, publishConfig } = readManifest(PACKAGE_DIR);
    expect(
      Object.keys(exports).filter((key) => !(key in publishConfig.exports)),
    ).toEqual(SOURCE_ONLY_EXPORTS);
  });

  it("restores the repository manifest byte for byte, even after an interrupted pack", () => {
    const dir = path.join(workDir, "restore");
    mkdirSync(dir);
    cpSync(
      path.join(PACKAGE_DIR, "package.json"),
      path.join(dir, "package.json"),
    );
    const original = readFileSync(path.join(dir, "package.json"), "utf8");
    const script = path.join(PACKAGE_DIR, "scripts", "pack-manifest.cjs");
    const run = (command: string) =>
      spawnSync(process.execPath, [script, command, dir], { encoding: "utf8" });
    run("apply");
    run("apply");
    expect(readFileSync(path.join(dir, "package.json"), "utf8")).not.toBe(
      original,
    );
    run("restore");
    expect(readFileSync(path.join(dir, "package.json"), "utf8")).toBe(original);
  });

  it("keeps source exports in the repository and wires the pack steps", () => {
    const { exports, scripts } = readManifest(PACKAGE_DIR);
    expect(exports["."]).toBe("./src/index.ts");
    expect(scripts.prepack).toMatch(/build.*pack-manifest\.cjs apply$/);
    expect(scripts.postpack).toBe("node scripts/pack-manifest.cjs restore");
  });
});
