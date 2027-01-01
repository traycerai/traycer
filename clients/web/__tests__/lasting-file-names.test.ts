// @vitest-environment node
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build, type Plugin } from "vite";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { importMapOf } from "../scripts/import-map";

const webRoot = resolve(import.meta.dirname, "..");
const mainEntry = resolve(webRoot, "src", "main.tsx");

/** An app of three files in a row, of which a release changes the last. */
function standInApp(leaf: string): Plugin {
  const sources = new Map([
    [mainEntry, 'void import("stand-in:screen");'],
    [
      "stand-in:screen",
      'void import("stand-in:leaf").then((leaf) => { document.title = leaf.text; });',
    ],
    ["stand-in:leaf", `export const text = ${JSON.stringify(leaf)};`],
  ]);
  return {
    name: "lasting-file-names-test-app",
    enforce: "pre",
    resolveId: (id) => (id.startsWith("stand-in:") ? id : null),
    load: (id) => sources.get(id) ?? null,
  };
}

let outDir = "";

async function release(name: string, leaf: string) {
  const folder = join(outDir, name);
  await build({
    configFile: resolve(webRoot, "vite.config.ts"),
    logLevel: "silent",
    plugins: [standInApp(leaf)],
    build: { outDir: folder },
  });
  const page = await readFile(join(folder, "index.html"), "utf8");
  const map: unknown = JSON.parse(importMapOf(page));
  const names = await readdir(join(folder, "app-assets"));
  const files = new Map(
    await Promise.all(
      names
        .filter((file) => file.endsWith(".js"))
        .map(async (file): Promise<[string, string]> => [
          file,
          await readFile(join(folder, "app-assets", file), "utf8"),
        ]),
    ),
  );
  return { files, map };
}

beforeAll(async () => {
  vi.stubEnv("TRAYCER_WEB_ENV", "production");
  outDir = await mkdtemp(join(tmpdir(), "traycer-web-lasting-names-"));
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await rm(outDir, { recursive: true, force: true });
});

// A returning browser downloads exactly the files with a new name.
it("gives a new name to the changed file alone", async () => {
  const before = await release("before", "one");
  const after = await release("after", "two");

  const added = [...after.files].filter(([name]) => !before.files.has(name));
  expect(added).toHaveLength(1);
  expect(added[0][1]).toContain("two");
  expect(after.files.size).toBe(before.files.size);
  expect(after.map).not.toEqual(before.map);
  for (const [name, text] of after.files) {
    expect(before.files.get(name) ?? text).toBe(text);
  }
}, 60_000);
