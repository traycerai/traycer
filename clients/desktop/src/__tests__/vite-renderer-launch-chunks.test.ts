// @vitest-environment node

import { build, loadConfigFromFile, normalizePath, type Rolldown } from "vite";
import { describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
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
const TASK_PAGE = normalizePath(
  path.resolve(
    DESKTOP_ROOT,
    "../gui-app/src/components/epic-tabs/epic-surface.tsx",
  ),
);
const START_PAGE = normalizePath(
  path.resolve(
    DESKTOP_ROOT,
    "../gui-app/src/components/home/landing-draft-surface.tsx",
  ),
);
const START_PAGE_PROVIDER = normalizePath(
  path.resolve(
    DESKTOP_ROOT,
    "../gui-app/src/providers/draft-surface-provider.tsx",
  ),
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
  it("groups app startup dependencies and keeps sibling imports lazy", async () => {
    const entry = file("entry.ts");
    const preferences = file("preferences.ts");
    // Use two real group roots and one ordinary module. The two lazy
    // features share different dependencies with the startup app, which gets
    // one of the roots only through the other.
    const sharedA = normalizePath(
      path.resolve(
        DESKTOP_ROOT,
        "../gui-app/src/components/chat/composer/chat-composer.tsx",
      ),
    );
    const throughA = normalizePath(
      path.resolve(
        DESKTOP_ROOT,
        "../gui-app/src/markdown/traycer-markdown.tsx",
      ),
    );
    const sharedB = file("shared-b.ts");
    const lazyA = file("lazy-a.ts");
    const lazyB = file("lazy-b.ts");
    // Shared with a lazy feature, so the task page needs it from a file of
    // its own.
    const pagePart = file("page-part.ts");
    const pageStyle = file("page.css");
    const modules = new Map<string, string>([
      [
        entry,
        `import ${JSON.stringify(preferences)};
Reflect.set(globalThis, "launchLazy", {
  a: () => import(${JSON.stringify(lazyA)}),
  b: () => import(${JSON.stringify(lazyB)}),
  page: () => import(${JSON.stringify(TASK_PAGE)}),
  start: () => import(${JSON.stringify(START_PAGE)}),
  provider: () => import(${JSON.stringify(START_PAGE_PROVIDER)}),
});
void import(${JSON.stringify(RENDERER_APP)}).then(({ start }) => start());`,
      ],
      [preferences, 'Reflect.set(globalThis, "preference", "ready");'],
      [
        sharedA,
        `import ${JSON.stringify(preferences)}; import { through } from ${JSON.stringify(throughA)}; export const a = "a"; Reflect.set(globalThis, "sharedA", [a, through]);`,
      ],
      [
        throughA,
        'export const through = "through"; Reflect.set(globalThis, "throughA", through);',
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
        `import { b } from ${JSON.stringify(sharedB)}; import { part } from ${JSON.stringify(pagePart)}; Reflect.set(globalThis, "lazyB", [b, part]);`,
      ],
      [
        pagePart,
        'export const part = "part"; Reflect.set(globalThis, "pagePart", part);',
      ],
      [
        TASK_PAGE,
        `import { a } from ${JSON.stringify(sharedA)}; import { part } from ${JSON.stringify(pagePart)}; import ${JSON.stringify(pageStyle)}; Reflect.set(globalThis, "taskPage", [a, part]);`,
      ],
      [pageStyle, ".task-page { color: red; }"],
      [
        START_PAGE,
        `import ${JSON.stringify(TASK_PAGE)}; Reflect.set(globalThis, "startPage", "start");`,
      ],
      [
        START_PAGE_PROVIDER,
        'Reflect.set(globalThis, "startPageProvider", "provider");',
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
              return `import { a } from ${JSON.stringify(sharedA)};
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
      [RENDERER_APP, sharedA, sharedB].some((id) =>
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
    expect(
      [lazyA, lazyB, TASK_PAGE, START_PAGE, START_PAGE_PROVIDER, pagePart].some(
        (id) => inClosure(appClosure, id),
      ),
    ).toBe(false);
    // What the start needs beyond the entry's own files, read from the build.
    const startup = [...appClosure].filter((chunk) => !entryClosure.has(chunk));
    expect(new Set(startup)).toEqual(
      new Set([appChunk, chunkFor(sharedA), chunkFor(throughA)]),
    );
    expect(startup).toHaveLength(3);
    expect(chunkFor(sharedB)).toBe(appChunk);

    const index = outputs.find((output) => output.fileName === "index.html");
    if (index?.type !== "asset") throw new Error("Missing renderer HTML");
    const hints = [
      ...String(index.source).matchAll(
        /<link\b[^>]*rel="modulepreload"[^>]*href="\.\/([^"]+)"[^>]*>/g,
      ),
    ].map((match) => match[1]);
    // Every file the start needs first, then the pages a window can start on:
    // each file once, and nothing that only another lazy feature needs.
    const pages = [TASK_PAGE, START_PAGE, START_PAGE_PROVIDER];
    expect(pages.filter((id) => !existsSync(id))).toEqual([]);
    expect(hints[0]).toBe(appChunk.fileName);
    const app = startup.map((chunk) => chunk.fileName);
    const linked = [
      ...app,
      ...[...pages, pagePart].map((id) => chunkFor(id).fileName),
    ];
    expect(new Set(linked).size).toBe(linked.length);
    expect(hints.slice(0, app.length).toSorted()).toEqual(app.toSorted());
    expect(hints.toSorted()).toEqual(linked.toSorted());

    const styles = outputs
      .map((output) => output.fileName)
      .filter((fileName) => fileName.endsWith(".css"));
    expect(styles).toHaveLength(1);
    expect(
      String(index.source).match(
        /<link\b[^>]*rel="preload"[^>]*as="style"[^>]*href="\.\/[^"]+"[^>]*>/g,
      ),
    ).toEqual([expect.stringContaining(`href="./${styles[0]}"`)]);
  });
});
