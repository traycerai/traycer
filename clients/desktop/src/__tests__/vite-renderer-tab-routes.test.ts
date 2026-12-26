// @vitest-environment node

import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build, loadConfigFromFile, normalizePath, type Plugin } from "vite";
import { expect, it } from "vitest";

const DESKTOP_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);
const ROUTES = path.resolve(DESKTOP_ROOT, "..", "gui-app", "src", "routes");
const ENTRY = "\0every-route";

// Load the real production config during collection. Bundling the renderer
// plugins can otherwise consume most of the route build's timeout.
const loaded = await loadConfigFromFile(
  { command: "build", mode: "production" },
  path.join(DESKTOP_ROOT, "vite.renderer.config.ts"),
  DESKTOP_ROOT,
);

/** Routes that draw their own page, or whose page the tabs load late anyway. */
const DRAWS_ITS_OWN_PAGE = /^(?:onboarding|when-you-quit|settings)\b/;

/**
 * The router's loading screen lies over the page `TopLevelTabHost` draws, and
 * it comes while a route waits for a chunk of its own to run. So a route whose
 * page the tabs draw must have none: it names no component, or keeps it with
 * `codeSplitGroupings: []`.
 */
it("splits no component off a route whose page the tabs draw", async () => {
  if (loaded === null) throw new Error("could not load renderer Vite config");
  const routerPlugins = (loaded.config.plugins ?? [])
    .flat()
    .filter(
      (plugin): plugin is Plugin =>
        plugin !== null &&
        typeof plugin === "object" &&
        "name" in plugin &&
        plugin.name.startsWith("tanstack"),
    );
  const routes = readdirSync(ROUTES, { recursive: true, encoding: "utf8" })
    .filter(
      (file) =>
        file.endsWith(".tsx") && !/__tests__|route-components/.test(file),
    )
    .map((file) => normalizePath(path.join(ROUTES, file)));
  const splitOff = new Set<string>();

  await build({
    configFile: false,
    root: DESKTOP_ROOT,
    logLevel: "error",
    plugins: [
      {
        name: "every-route",
        enforce: "pre",
        resolveId(source, importer) {
          if (source === ENTRY) return ENTRY;
          if (importer === ENTRY) return source;
          if (importer !== undefined && source.includes("tsr-split"))
            splitOff.add(
              normalizePath(path.relative(ROUTES, importer.split("?")[0])),
            );
          return { id: source, external: true };
        },
        load: (id) =>
          id === ENTRY
            ? routes.map((file) => `import ${JSON.stringify(file)};`).join("\n")
            : null,
      },
      ...routerPlugins,
    ],
    build: { write: false, rolldownOptions: { input: ENTRY } },
  });

  expect(splitOff).toContain("onboarding.tsx");
  expect(
    [...splitOff].filter((file) => !DRAWS_ITS_OWN_PAGE.test(file)),
  ).toEqual([]);
});
