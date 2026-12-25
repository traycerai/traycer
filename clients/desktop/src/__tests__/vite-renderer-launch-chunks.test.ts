// @vitest-environment node

import { build, loadConfigFromFile, normalizePath, type Rolldown } from "vite";
import { describe, expect, it } from "vitest";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DESKTOP_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);
const RENDERER_ROOT = path.join(DESKTOP_ROOT, "src", "renderer-shell");
const RENDERER_APP = normalizePath(
  path.resolve(RENDERER_ROOT, "renderer-app.tsx"),
);
const FIXTURE_ROOT = normalizePath(
  path.join(RENDERER_ROOT, "__launch_fixture__"),
);
const CONFIG = path.join(DESKTOP_ROOT, "vite.renderer.config.ts");
const file = (name: string) => normalizePath(path.join(FIXTURE_ROOT, name));

type OutputChunk = Rolldown.OutputChunk;

const normalizedId = (id: string) => normalizePath(id.split("?")[0] ?? "");
const hasModule = (chunk: OutputChunk, id: string) =>
  chunk.moduleIds.some((moduleId) => normalizedId(moduleId) === id);

function staticClosure(start: OutputChunk, chunks: readonly OutputChunk[]) {
  const byFile = new Map(chunks.map((chunk) => [chunk.fileName, chunk]));
  const seen = new Set<OutputChunk>();
  const visit = (chunk: OutputChunk) => {
    if (seen.has(chunk)) return;
    seen.add(chunk);
    for (const fileName of chunk.imports) {
      const imported = byFile.get(fileName);
      if (imported !== undefined) visit(imported);
    }
  };
  visit(start);
  return seen;
}

describe("desktop renderer launch chunks", () => {
  it("groups app startup dependencies, keeps sibling imports lazy and table-building libraries apart", async () => {
    const entry = file("entry.ts");
    const preferences = file("preferences.ts");
    // Use one real group root and one ordinary module. The two lazy
    // features share different dependencies with the startup app.
    const sharedA = normalizePath(
      path.resolve(
        DESKTOP_ROOT,
        "../gui-app/src/components/chat/composer/chat-composer.tsx",
      ),
    );
    const sharedB = file("shared-b.ts");
    const lazyA = file("lazy-a.ts");
    const lazyB = file("lazy-b.ts");
    // The entry reaches the first two and the app the last two, as in the real
    // build.
    const entryTable = file("node_modules/posthog-js/index.js");
    const sharedTable = file("node_modules/fflate/index.js");
    const appTable = file("node_modules/tldts/index.js");
    const modules = new Map<string, string>([
      [
        entry,
        `import ${JSON.stringify(preferences)};
Reflect.set(globalThis, "launchLazy", {
  a: () => import(${JSON.stringify(lazyA)}),
  b: () => import(${JSON.stringify(lazyB)}),
});
void import(${JSON.stringify(RENDERER_APP)}).then(({ start }) => start());`,
      ],
      [
        preferences,
        `import ${JSON.stringify(entryTable)}; import ${JSON.stringify(sharedTable)}; Reflect.set(globalThis, "preference", "ready");`,
      ],
      [entryTable, 'Reflect.set(globalThis, "entryTable", "ready");'],
      [sharedTable, 'Reflect.set(globalThis, "sharedTable", "ready");'],
      [appTable, 'Reflect.set(globalThis, "appTable", "ready");'],
      [
        sharedA,
        `import ${JSON.stringify(preferences)}; export const a = "a"; Reflect.set(globalThis, "sharedA", a);`,
      ],
      [
        sharedB,
        `import ${JSON.stringify(preferences)}; export const b = "b"; Reflect.set(globalThis, "sharedB", b);`,
      ],
      [
        lazyA,
        `import { a } from ${JSON.stringify(sharedA)}; Reflect.set(globalThis, "lazyA", a);`,
      ],
      [
        lazyB,
        `import { b } from ${JSON.stringify(sharedB)}; Reflect.set(globalThis, "lazyB", b);`,
      ],
    ]);
    const loaded = await loadConfigFromFile(
      { command: "build", mode: "production" },
      CONFIG,
      DESKTOP_ROOT,
    );
    if (loaded === null) throw new Error("could not load renderer Vite config");
    const preload = loaded.config.plugins?.find(
      (plugin) =>
        plugin !== null &&
        typeof plugin === "object" &&
        !Array.isArray(plugin) &&
        "name" in plugin &&
        plugin.name === "traycer-preload-renderer-app",
    );
    if (preload === undefined)
      throw new Error("renderer app preload plugin missing");

    const result = await build({
      ...loaded.config,
      configFile: false,
      logLevel: "error",
      plugins: [
        preload,
        {
          name: "renderer-launch-fixture",
          enforce: "pre",
          resolveId(source) {
            if (source === "/__launch_fixture__/entry.ts") return entry;
            const id = normalizedId(path.resolve(source));
            return id === RENDERER_APP || modules.has(id) ? id : null;
          },
          load(id) {
            const normalized = normalizedId(id);
            if (
              normalized ===
              normalizedId(path.join(RENDERER_ROOT, "index.html"))
            ) {
              return '<html><head></head><body><script type="module" src="/__launch_fixture__/entry.ts"></script></body></html>';
            }
            if (normalized === RENDERER_APP) {
              return `import ${JSON.stringify(appTable)};
import ${JSON.stringify(sharedTable)};
import { a } from ${JSON.stringify(sharedA)};
import { b } from ${JSON.stringify(sharedB)};
export function start() { Reflect.set(globalThis, "startupShared", [a, b]); }`;
            }
            return modules.get(normalized) ?? null;
          },
        },
      ],
      build: { ...loaded.config.build, write: false, emptyOutDir: false },
    });
    const bundles = Array.isArray(result) ? result : [result];
    const outputs = bundles.flatMap((bundle) => {
      if (!("output" in bundle)) throw new Error("Expected a one-shot build");
      return bundle.output;
    });
    const chunks = outputs.filter((output) => output.type === "chunk");
    const chunkFor = (id: string) => {
      const matches = chunks.filter((chunk) => hasModule(chunk, id));
      expect(matches, `chunk for ${id}`).toHaveLength(1);
      const match = matches[0];
      if (match === undefined) throw new Error(`missing chunk for ${id}`);
      return match;
    };
    const entryChunk = chunkFor(entry);
    const appChunk = chunkFor(RENDERER_APP);
    const lazyAChunk = chunkFor(lazyA);
    const lazyBChunk = chunkFor(lazyB);
    expect(lazyAChunk.fileName).not.toBe(lazyBChunk.fileName);
    const entryClosure = staticClosure(entryChunk, chunks);
    const appClosure = staticClosure(appChunk, chunks);

    const inClosure = (closure: Set<OutputChunk>, id: string) =>
      [...closure].some((chunk) => hasModule(chunk, id));
    expect(inClosure(entryClosure, preferences)).toBe(true);
    expect(
      [RENDERER_APP, sharedA, sharedB, appTable].some((id) =>
        inClosure(entryClosure, id),
      ),
    ).toBe(false);
    expect(entryChunk.dynamicImports).toEqual(
      expect.arrayContaining([
        appChunk.fileName,
        lazyAChunk.fileName,
        lazyBChunk.fileName,
      ]),
    );
    expect(inClosure(appClosure, preferences)).toBe(true);
    expect([sharedA, sharedB].every((id) => inClosure(appClosure, id))).toBe(
      true,
    );
    expect([lazyA, lazyB].some((id) => inClosure(appClosure, id))).toBe(false);
    const startup = new Set([appChunk, chunkFor(sharedA), chunkFor(sharedB)]);
    expect(startup.size).toBe(2);
    expect(chunkFor(sharedA)).not.toBe(appChunk);
    for (const table of [entryTable, sharedTable, appTable]) {
      expect(chunkFor(table).moduleIds.map(normalizedId)).toEqual([table]);
    }

    const index = outputs.find((output) => output.fileName === "index.html");
    if (index?.type !== "asset") throw new Error("Missing renderer HTML");
    const hints =
      String(index.source).match(/<link\b[^>]*rel="modulepreload"[^>]*>/g) ??
      [];
    expect(hints.join(" ")).toContain(`href="./${appChunk.fileName}"`);
    for (const lazy of [lazyAChunk, lazyBChunk]) {
      expect(hints.join(" ")).not.toContain(lazy.fileName);
    }
  });
});
