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
const guiModule = (name: string) =>
  normalizePath(path.resolve(DESKTOP_ROOT, "../gui-app/src", name));
const TASK_PAGE = guiModule("components/epic-tabs/epic-surface.tsx");
const CHAT_SURFACES = guiModule(
  "components/epic-canvas/surface-host/hosted-chat-surfaces.tsx",
);
const START_PAGE = guiModule("components/home/landing-draft-surface.tsx");
const START_PAGE_PROVIDER = guiModule("providers/draft-surface-provider.tsx");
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
    // Use two real group roots and one ordinary module. The two lazy
    // features share different dependencies with the startup app, which gets
    // one of the roots only through the other.
    const sharedA = guiModule("components/chat/composer/chat-composer.tsx");
    const throughA = guiModule("markdown/traycer-markdown.tsx");
    const sharedB = file("shared-b.ts");
    const lazyA = file("lazy-a.ts");
    const lazyB = file("lazy-b.ts");
    const appStyle = file("app.css");
    const lazyStyle = file("lazy.css");
    // Shared with a lazy feature, so the task page needs it from a file of its
    // own.
    const pagePart = file("page-part.ts");
    const pageStyle = file("page.css");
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
  page: () => import(${JSON.stringify(TASK_PAGE)}),
  chats: () => import(${JSON.stringify(CHAT_SURFACES)}),
  start: () => import(${JSON.stringify(START_PAGE)}),
  provider: () => import(${JSON.stringify(START_PAGE_PROVIDER)}),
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
        `import ${JSON.stringify(preferences)}; import ${JSON.stringify(appStyle)}; import { through } from ${JSON.stringify(throughA)}; export const a = "a"; Reflect.set(globalThis, "sharedA", [a, through]);`,
      ],
      [
        throughA,
        'export const through = "through"; Reflect.set(globalThis, "throughA", through);',
      ],
      [appStyle, ".app { color: blue; }"],
      [lazyStyle, ".lazy { color: red; }"],
      [
        sharedB,
        `import ${JSON.stringify(preferences)}; export const b = "b"; Reflect.set(globalThis, "sharedB", b);`,
      ],
      [
        lazyA,
        `import { a } from ${JSON.stringify(sharedA)}; import ${JSON.stringify(lazyStyle)}; Reflect.set(globalThis, "lazyA", a);`,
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
      [pageStyle, ".task-page { color: green; }"],
      [CHAT_SURFACES, 'Reflect.set(globalThis, "chats", "ready");'],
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
    const pages = [TASK_PAGE, CHAT_SURFACES, START_PAGE, START_PAGE_PROVIDER];
    expect(pages.filter((id) => !existsSync(id))).toEqual([]);
    expect(
      [lazyA, lazyB, pagePart, ...pages].some((id) =>
        inClosure(appClosure, id),
      ),
    ).toBe(false);
    // What the app needs beyond the page's own files, read from the build.
    const startup = [...appClosure].filter((chunk) => !entryClosure.has(chunk));
    expect(new Set(startup)).toEqual(
      new Set([
        appChunk,
        chunkFor(sharedA),
        chunkFor(throughA),
        chunkFor(appTable),
      ]),
    );
    expect(startup).toHaveLength(4);
    expect(chunkFor(sharedB)).toBe(appChunk);
    for (const table of [entryTable, sharedTable, appTable]) {
      expect(chunkFor(table).moduleIds.map(normalizedId)).toEqual([table]);
    }

    const index = outputs.find((output) => output.fileName === "index.html");
    if (index?.type !== "asset") throw new Error("Missing renderer HTML");
    const html = String(index.source);
    const held = /<template id="start-files">([\s\S]*?)<\/template>/.exec(
      html,
    )?.[1];
    if (held === undefined) throw new Error("Missing the start files' links");
    const linked = (markup: string, rel: string) =>
      [...markup.matchAll(/<link\b[^>]*>/g)]
        .map(([link]) => link)
        .filter((link) => link.includes(` rel="${rel}"`))
        .map((link) => /href="\.\/([^"]+)"/.exec(link)?.[1]);
    // Beside what its script imports, the page fetches the app's own file and
    // no other: whatever it fetches is compiled beside its script and holds
    // back the window's first paint.
    const page = html.replace(held, "");
    expect(linked(page, "modulepreload").toSorted()).toEqual(
      [chunkFor(entryTable), chunkFor(sharedTable), appChunk]
        .map((chunk) => chunk.fileName)
        .toSorted(),
    );
    expect(linked(page, "preload")).toEqual([]);
    // Its script fetches the rest of what the app needs, then what the pages a
    // window can start on need, each file once, and nothing only another lazy
    // feature needs.
    const sortedNames = (modules: string[]) =>
      [...new Set(modules.map((id) => chunkFor(id).fileName))].toSorted();
    const pageNames = sortedNames([...pages, pagePart]);
    expect(pageNames).toHaveLength(5);
    const scripts = linked(held, "modulepreload");
    expect(scripts.slice(0, 3).toSorted()).toEqual(
      sortedNames([sharedA, throughA, appTable]),
    );
    expect(scripts.slice(3).toSorted()).toEqual(pageNames);
    const styles = outputs.filter(
      (output) =>
        output.type === "asset" &&
        /\.(?:app|task-page)\b/.test(String(output.source)),
    );
    expect(styles).toHaveLength(2);
    expect(linked(held, "preload").toSorted()).toEqual(
      styles.map((output) => output.fileName).toSorted(),
    );
    expect(held.match(/ as="style"/g)).toHaveLength(2);
    // The app asks for them in this mode: a link without it fetches in vain.
    for (const [link] of held.matchAll(/<link\b[^>]*>/g))
      expect(link).toMatch(/ crossorigin\b/);
  });
});
