// @vitest-environment node
import type { PluginOptions } from "babel-plugin-react-compiler";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
  type PathOrFileDescriptor,
} from "node:fs";
import type * as NodeFs from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { build, createServer, type TransformResult } from "vite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  compilerPackages,
  reactCompilerPlugin,
} from "../react-compiler-plugin";

// Each does what the real call does, unless a case makes the disk misbehave.
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>();
  return {
    ...actual,
    rmSync: vi.fn(actual.rmSync),
    utimesSync: vi.fn(actual.utimesSync),
    writeFileSync: vi.fn(actual.writeFileSync),
  };
});
const realFs = await vi.importActual<typeof NodeFs>("node:fs");

const require = createRequire(import.meta.url);
const devStack = require("../dev/dev-stack.cjs") as {
  prepareCompiledModulesDir: (directory: string, now: number) => string;
};

const COMPONENT = [
  'import { useState } from "react";',
  "export function App() {",
  "  const [count] = useState(0);",
  "  return <div>{count}</div>;",
  "}",
].join("\n");

// A conditional hook call. Under `panicThreshold: "all_errors"` the compiler
// raises it as a fatal diagnostic and the transform throws.
const CONDITIONAL_HOOK = [
  'import { useState } from "react";',
  "export function App({ on }: { on: boolean }) {",
  "  if (on) {",
  "    useState(0);",
  "  }",
  "  return <div />;",
  "}",
].join("\n");

let root: string;
let cacheDir: string;
let configFile: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "react-compiler-plugin-")));
  cacheDir = join(root, "cache");
  configFile = join(root, "vite.config.ts");
  writeFileSync(configFile, "export default {}");
});

afterEach(() => {
  vi.resetAllMocks();
  rmSync(root, { recursive: true, force: true });
});

async function compileAt(
  projectRoot: string,
  entry: string,
  source: string,
  compilerOptions: PluginOptions,
): Promise<string> {
  mkdirSync(projectRoot, { recursive: true });
  mkdirSync(dirname(entry), { recursive: true });
  writeFileSync(entry, source);
  const result = await build({
    root: projectRoot,
    configFile: false,
    logLevel: "silent",
    plugins: [
      await reactCompilerPlugin({
        compilerOptions,
        cacheDir,
        keyFiles: [configFile],
      }),
    ],
    build: {
      write: false,
      minify: false,
      rolldownOptions: { input: entry, external: [/^react(\/|$)/] },
    },
  });
  const output = Array.isArray(result) ? result[0] : result;
  if (!("output" in output)) throw new Error("build returned a watcher");
  return output.output[0].code;
}

async function compileApp(
  source: string,
  compilerOptions: PluginOptions,
): Promise<string> {
  return compileAt(root, join(root, "App.tsx"), source, compilerOptions);
}

// The module as the dev server hands it to the window: compiled, then made
// plain JavaScript, with the map back to its source.
async function serveApp(folder: string | undefined): Promise<TransformResult> {
  writeFileSync(join(root, "App.tsx"), COMPONENT);
  const server = await createServer({
    root,
    configFile: false,
    logLevel: "silent",
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    plugins: [
      // React is not installed beside the module.
      {
        name: "stand-in-react",
        enforce: "pre",
        resolveId: (id) => (/^react(\/|$)/.test(id) ? `\0${id}` : null),
        load: (id) => (id.startsWith("\0react") ? "" : null),
      },
      await reactCompilerPlugin({
        compilerOptions: {},
        cacheDir: folder,
        keyFiles: [configFile],
      }),
    ],
  });
  try {
    const served = await server.transformRequest("/App.tsx");
    if (served === null) throw new Error("the dev server served nothing");
    return served;
  } finally {
    await server.close();
  }
}

function entries(): string[] {
  return readdirSync(cacheDir).filter((name) => name.endsWith(".json"));
}

function onlyEntry(): string {
  const [name, ...others] = entries();
  if (name === undefined || others.length > 0) {
    throw new Error(`expected one entry, found ${entries().join(", ")}`);
  }
  return join(cacheDir, name);
}

function inCache(file: PathOrFileDescriptor): boolean {
  return String(file).startsWith(cacheDir);
}

// A disk that fills up part way through an entry.
function fillTheDiskWhileStoring(): void {
  vi.mocked(writeFileSync).mockImplementation((file, data, options) => {
    if (!inCache(file)) return realFs.writeFileSync(file, data, options);
    realFs.writeFileSync(file, String(data).slice(0, 20));
    throw new Error("ENOSPC: no space left on device, write");
  });
}

// Replaces every stored entry's code with a side effect the build keeps, so a
// build that emits the marker was served from the cache and one that does not
// compiled the module again.
function markEntries(marker: string): void {
  for (const name of entries()) {
    const file = join(cacheDir, name);
    const stored = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(
      file,
      JSON.stringify({ ...stored, code: `console.log("${marker}");` }),
    );
  }
}

describe("reactCompilerPlugin's compiled-module cache", () => {
  it("reaches the compiler and Babel through the installed plugins", () => {
    const packages = compilerPackages(import.meta.filename);
    for (const name of [
      "@babel/core",
      "@babel/generator",
      "@babel/traverse",
      "@babel/parser",
      "@babel/types",
      "babel-plugin-react-compiler",
    ]) {
      expect(
        packages.some((id) => id.startsWith(name + "@")),
        name,
      ).toBe(true);
    }
  });

  it("keys only on the dependencies resolved from each importer", () => {
    const declare = (base: string, name: string, fields: object) => {
      const dir = join(base, "node_modules", name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({ name, version: "1", ...fields }),
      );
      return dir;
    };
    const key = () => compilerPackages(join(root, "plugin.ts"));
    const plugin = declare(root, "@rolldown/plugin-babel", {
      peerDependencies: { compiler: "*" },
    });
    declare(root, "@vitejs/plugin-react", {
      optionalDependencies: { absent: "*" },
    });
    expect(key).toThrow("Missing compiler dependency compiler");
    const compiler = declare(plugin, "compiler", {
      dependencies: { parser: "*" },
    });
    expect(key).toThrow("Missing compiler dependency parser");
    declare(root, "parser", {});
    const initial = key();
    declare(root, "unrelated", {});
    expect(key()).toEqual(initial);
    declare(root, "parser", { version: "2" });
    expect(key()).not.toEqual(initial);
    declare(compiler, "parser", {});
    expect(key()).toEqual(initial);
  });

  it("compiles the module, stores it, and serves it again unchanged", async () => {
    const compiled = await compileApp(COMPONENT, {});
    expect(compiled).toContain("react/compiler-runtime");
    expect(entries()).toHaveLength(1);

    markEntries("served-from-cache");
    expect(await compileApp(COMPONENT, {})).toContain("served-from-cache");
    expect(entries()).toHaveLength(1);
  });

  it("never stores a module whose compile raises a fatal diagnostic", async () => {
    const options: PluginOptions = { panicThreshold: "all_errors" };
    await expect(compileApp(CONDITIONAL_HOOK, options)).rejects.toThrow();
    expect(entries()).toEqual([]);
    await expect(compileApp(CONDITIONAL_HOOK, options)).rejects.toThrow();
    expect(entries()).toEqual([]);
  });

  it("misses when a compiler option changes", async () => {
    await compileApp(COMPONENT, {});
    markEntries("stale");

    const recompiled = await compileApp(COMPONENT, { compilationMode: "all" });
    expect(recompiled).not.toContain("stale");
    expect(recompiled).toContain("react/compiler-runtime");
    expect(entries()).toHaveLength(2);
  });

  it("misses when a key file changes", async () => {
    await compileApp(COMPONENT, {});
    markEntries("stale");

    writeFileSync(configFile, "export default { mode: 'test' }");
    expect(await compileApp(COMPONENT, {})).not.toContain("stale");
    expect(entries()).toHaveLength(2);
  });

  it("misses when the module's code changes", async () => {
    await compileApp(COMPONENT, {});
    markEntries("stale");

    const changed = COMPONENT.replace("useState(0)", "useState(1)");
    expect(await compileApp(changed, {})).not.toContain("stale");
    expect(entries()).toHaveLength(2);
  });

  it("keys on the module's path from the Vite root across checkout locations", async () => {
    const linuxRoot = join(root, "linux", "clients", "desktop");
    const macosRoot = join(root, "macos", "clients", "desktop");

    await compileAt(
      linuxRoot,
      join(root, "linux", "clients", "gui-app", "App.tsx"),
      COMPONENT,
      {},
    );
    expect(entries()).toHaveLength(1);
    markEntries("served-across-roots");

    expect(
      await compileAt(
        macosRoot,
        join(root, "macos", "clients", "gui-app", "App.tsx"),
        COMPONENT,
        {},
      ),
    ).toContain("served-across-roots");
    expect(entries()).toHaveLength(1);

    const sibling = await compileAt(
      macosRoot,
      join(root, "macos", "clients", "gui-app", "Other.tsx"),
      COMPONENT,
      {},
    );
    expect(sibling).toContain("react/compiler-runtime");
    expect(sibling).not.toContain("served-across-roots");
    expect(entries()).toHaveLength(2);
  });

  it("serves from the cache exactly the code and map the compiler gave", async () => {
    const compiled = await serveApp(undefined);
    const stored = await serveApp(cacheDir);
    vi.mocked(writeFileSync).mockClear();
    const served = await serveApp(cacheDir);

    // Served, not compiled again: nothing was written to the cache.
    expect(
      vi.mocked(writeFileSync).mock.calls.filter(([file]) => inCache(file)),
    ).toEqual([]);
    expect(compiled.code).toContain("react/compiler-runtime");
    expect(JSON.stringify(compiled.map)).toContain("const [count]");
    for (const result of [stored, served]) {
      expect(result.code).toBe(compiled.code);
      expect(JSON.stringify(result.map)).toBe(JSON.stringify(compiled.map));
    }
  });

  it.each([
    ["cut short", (written: string) => written.slice(0, written.length / 2)],
    ["left empty", () => ""],
    ["filled with zeros", (written: string) => "\0".repeat(written.length)],
  ])(
    "compiles the module again and rewrites an entry %s",
    async (_state, damage) => {
      await compileApp(COMPONENT, {});
      const entry = onlyEntry();
      writeFileSync(entry, damage(readFileSync(entry, "utf8")));

      expect(await compileApp(COMPONENT, {})).toContain(
        "react/compiler-runtime",
      );
      // Written again: the next build is served from it.
      markEntries("served-from-cache");
      expect(await compileApp(COMPONENT, {})).toContain("served-from-cache");
    },
  );

  // Windows ignores the mode, and root reads the file whatever it says.
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "compiles the module again and rewrites an entry it cannot read",
    async () => {
      await compileApp(COMPONENT, {});
      chmodSync(onlyEntry(), 0);

      expect(await compileApp(COMPONENT, {})).toContain(
        "react/compiler-runtime",
      );
      markEntries("served-from-cache");
      expect(await compileApp(COMPONENT, {})).toContain("served-from-cache");
    },
  );

  it("compiles the module when its entry is removed as it is served", async () => {
    await compileApp(COMPONENT, {});
    markEntries("stale");
    // Another start's clean-up, between the read and the renewal of its age.
    vi.mocked(utimesSync).mockImplementationOnce((file, atime, mtime) => {
      rmSync(file);
      realFs.utimesSync(file, atime, mtime);
    });

    const served = await compileApp(COMPONENT, {});

    expect(served).toContain("react/compiler-runtime");
    expect(served).not.toContain("stale");
    expect(entries()).toHaveLength(1);
  });

  it("serves a module whose entry cannot be written, and keeps no part of it", async () => {
    fillTheDiskWhileStoring();

    expect(await compileApp(COMPONENT, {})).toContain("react/compiler-runtime");
    // Neither under the entry's name nor under the temporary one.
    expect(readdirSync(cacheDir)).toEqual([]);
  });

  it("serves the module even when the part written cannot be removed", async () => {
    fillTheDiskWhileStoring();
    vi.mocked(rmSync).mockImplementation((file, options) => {
      if (!inCache(String(file))) return realFs.rmSync(file, options);
      throw new Error("EPERM: operation not permitted, unlink");
    });

    expect(await compileApp(COMPONENT, {})).toContain("react/compiler-runtime");
    // The part is left, under a name no build reads.
    expect(readdirSync(cacheDir)).toHaveLength(1);
    expect(entries()).toEqual([]);
  });

  it("keeps an entry that is still served through the dev start's clean-up", async () => {
    await compileApp(COMPONENT, {});
    const entry = onlyEntry();
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1_000);
    utimesSync(entry, eightDaysAgo, eightDaysAgo);

    await compileApp(COMPONENT, {});
    devStack.prepareCompiledModulesDir(cacheDir, Date.now());

    expect(onlyEntry()).toBe(entry);
  });

  it("keeps nothing when the folder is named as empty", async () => {
    vi.mocked(writeFileSync).mockClear();
    const served = await serveApp("");

    expect(served.code).toContain("react/compiler-runtime");
    // Only the module itself: no entry, under this folder or any other.
    expect(vi.mocked(writeFileSync).mock.calls.map(([file]) => file)).toEqual([
      join(root, "App.tsx"),
    ]);
  });
});
