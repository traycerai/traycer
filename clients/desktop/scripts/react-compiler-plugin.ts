import babel from "@rolldown/plugin-babel";
import { reactCompilerPreset } from "@vitejs/plugin-react";
import type { PluginOptions } from "babel-plugin-react-compiler";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  realpathSync,
  readFileSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizePath, type Plugin } from "vite";

interface ReactCompilerPluginInput {
  /** JSON data only: the options are part of every cache key. */
  compilerOptions: PluginOptions;
  /**
   * Where compiled modules are kept between builds, or undefined (or empty)
   * to compile every module on every build, as a release build does.
   */
  cacheDir: string | undefined;
  /** Files that configure the transform, including the Vite plugin chain. */
  keyFiles: string[];
}

// Resolve from each importer. Bun can install a different peer beside each
// plugin, and a package's exports need not expose its manifest.
export function compilerPackages(from: string): string[] {
  const repo = fileURLToPath(new URL("../../../", import.meta.url));
  const root: { patchedDependencies: Record<string, string> } = JSON.parse(
    readFileSync(join(repo, "package.json"), "utf8"),
  );
  const packages = new Map<string, string>();
  const pending: [string, string, boolean][] = [
    [from, "@rolldown/plugin-babel", false],
    [from, "@vitejs/plugin-react", false],
  ];
  for (const [parent, name, optional] of pending) {
    // Vite and Rolldown supply the incoming code, id and module type already in the key.
    if (name === "vite" || name === "rolldown") continue;
    const file = createRequire(parent)
      .resolve.paths(name)
      ?.map((dir) => join(dir, name, "package.json"))
      .find(existsSync);
    if (!file) {
      if (optional) continue;
      throw new Error(`Missing compiler dependency ${name} from ${parent}`);
    }
    const manifest = realpathSync(file);
    if (packages.has(manifest)) continue;
    const pkg: {
      name: string;
      version: string;
      dependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
      peerDependenciesMeta?: Record<string, { optional?: boolean }>;
    } = JSON.parse(readFileSync(manifest, "utf8"));
    const id = `${pkg.name}@${pkg.version}`;
    const patch = root.patchedDependencies[id];
    packages.set(
      manifest,
      patch ? id + "\0" + readFileSync(join(repo, patch), "utf8") : id,
    );
    for (const dep in pkg.dependencies) pending.push([manifest, dep, false]);
    for (const dep in pkg.optionalDependencies)
      pending.push([manifest, dep, true]);
    for (const dep in pkg.peerDependencies) {
      const meta = pkg.peerDependenciesMeta?.[dep];
      pending.push([manifest, dep, meta?.optional === true]);
    }
  }
  return [...packages.values()].sort();
}

function removeIfPossible(file: string): void {
  try {
    rmSync(file, { force: true });
  } catch {
    // Nothing reads it, and the folder's clean-up by age takes it later.
  }
}

/**
 * The React Compiler as a Babel transform, optionally keeping each module's
 * compiled output so a build compiles only the modules that changed.
 *
 * An entry is keyed on the module's code and path from the Vite root, the
 * environment and module type, the compiler options and installed packages,
 * this file's own source and the content of `keyFiles`.
 * Babel reads no configuration file here (`@rolldown/plugin-babel` passes
 * `babelrc: false` and `configFile: false`), and the compiler reads one module
 * at a time, so nothing else reaches the output. Only a compile that returns
 * code is stored: a module that fails to compile throws before anything is
 * written, and fails every build that reaches it. A hit refreshes the entry's
 * modification time, which is how CI keeps only the entries its last build
 * used.
 */
export async function reactCompilerPlugin(
  input: ReactCompilerPluginInput,
): Promise<Plugin> {
  const plugin: Plugin = await babel({
    presets: [reactCompilerPreset(input.compilerOptions)],
  });
  const dir = input.cacheDir;
  const transform = plugin.transform;
  if (dir === undefined || dir === "" || typeof transform !== "object") {
    return plugin;
  }
  mkdirSync(dir, { recursive: true });
  let root = "";
  const configResolved = plugin.configResolved;
  plugin.configResolved = async function (config) {
    root = config.root;
    const handler =
      typeof configResolved === "function"
        ? configResolved
        : configResolved?.handler;
    await handler?.call(this, config);
  };
  const source = fileURLToPath(import.meta.url);
  const salt = createHash("sha256").update(
    JSON.stringify([input.compilerOptions, compilerPackages(source)]),
  );
  // This module decides how the compiler is configured, so its own source is
  // part of every key.
  for (const file of [source, ...input.keyFiles]) {
    salt.update("\0").update(readFileSync(file));
  }
  const saltHex = salt.digest("hex");
  const compile = transform.handler;
  transform.handler = async function (code, id, options) {
    const key = createHash("sha256")
      .update(
        [
          saltHex,
          this.environment?.name,
          options?.moduleType,
          normalizePath(relative(root, id)),
        ].join("\0"),
      )
      .update("\0")
      .update(code)
      .digest("hex");
    const entry = join(dir, `${key}.json`);
    try {
      const stored = JSON.parse(readFileSync(entry, "utf8"));
      const now = new Date();
      utimesSync(entry, now, now);
      return stored;
    } catch {
      // Nothing is stored, a clean-up removed the entry right after the read,
      // or the entry is damaged. Compiling writes it again.
    }
    const result = await compile.call(this, code, id, options);
    if (result !== undefined && result !== null && typeof result === "object") {
      const partial = `${entry}.${process.pid}`;
      try {
        writeFileSync(partial, JSON.stringify(result));
        renameSync(partial, entry);
      } catch {
        // A full disk costs the next build this module, not this one.
        removeIfPossible(partial);
      }
    }
    return result;
  };
  return plugin;
}
