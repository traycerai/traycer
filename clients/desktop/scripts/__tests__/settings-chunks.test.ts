// @vitest-environment node
import { build, type Rolldown } from "vite";
import { describe, expect, it } from "vitest";
import { settingsChunks } from "../settings-chunks";

const SETTINGS = "/app/components/settings";
const ROUTES = "/app/routes";
const LAZY = `${SETTINGS}/settings-lazy.ts`;
const MODAL = `${SETTINGS}/settings-modal-content.tsx`;
const TAB = `${SETTINGS}/settings-surface.tsx`;
const GENERAL = `${SETTINGS}/panels/general-settings-panel.tsx`;
const ALERTS = `${SETTINGS}/panels/alerts-settings-panel.tsx`;
const PROVIDERS = `${SETTINGS}/panels/providers-settings-panel.tsx`;
const SHELL = `${SETTINGS}/panels/shell-settings-panel.tsx`;
const PLUGINS = `${SETTINGS}/panels/provider-plugins-tab.tsx`;
const ROUTE = `${ROUTES}/settings.general.tsx`;
const EDITOR = "/app/editor.ts";
const LIBRARY = "/app/node_modules/@codemirror/view/index.js";
const WRAPPED = `${SETTINGS}/panels/sandboxes-settings-panel.tsx`;
const DEFINITIONS = `${SETTINGS}/panels/definitions.ts`;

interface Imports {
  readonly now: readonly string[];
  readonly later: readonly string[];
}

const now = (...ids: readonly string[]): Imports => ({ now: ids, later: [] });

/** The app's start, a second lazy surface, and Settings behind its one door. */
const APP: Readonly<Record<string, Imports>> = {
  "/app/entry.ts": { now: [], later: ["/app/app.ts"] },
  "/app/app.ts": {
    now: ["/app/button.ts", LAZY],
    later: ["/app/history.ts", ROUTE],
  },
  "/app/button.ts": now(),
  "/app/history.ts": now("/app/button.ts", "/app/list.ts"),
  "/app/list.ts": now(),
  [ROUTE]: now(GENERAL),
  [LAZY]: {
    now: [],
    later: [MODAL, TAB, GENERAL, ALERTS, PROVIDERS, SHELL, PLUGINS],
  },
  [MODAL]: now("/app/sidebar.ts"),
  [TAB]: now("/app/sidebar.ts"),
  "/app/sidebar.ts": now("/app/button.ts"),
  [GENERAL]: now("/app/button.ts", "/app/row.ts", "/app/clock.ts"),
  "/app/clock.ts": now("/app/clock-hands.ts"),
  "/app/clock-hands.ts": now("/app/clock.ts"),
  [ALERTS]: now("/app/row.ts", "/app/list.ts"),
  "/app/row.ts": now(),
  [PROVIDERS]: now("/app/row.ts", "/app/computer.ts", "/app/accounts.ts"),
  [SHELL]: now("/app/row.ts", "/app/computer.ts"),
  "/app/computer.ts": now(),
  "/app/accounts.ts": now(),
  [PLUGINS]: now("/app/accounts.ts"),
};

async function bundle(app: Readonly<Record<string, Imports>>) {
  const source = (id: string, imports: Imports): string =>
    [
      ...imports.now.map((other) => `import ${JSON.stringify(other)};`),
      `Reflect.set(globalThis, ${JSON.stringify(id)}, [`,
      ...imports.later.map(
        (other) => `() => import(${JSON.stringify(other)}),`,
      ),
      "]);",
    ].join("\n");
  const result = await build({
    configFile: false,
    logLevel: "silent",
    plugins: [
      {
        name: "made-up-app",
        enforce: "pre",
        resolveId: (id) => (id in app ? id : null),
        load: (id) => {
          const imports = app[id];
          return imports === undefined ? null : source(id, imports);
        },
      },
    ],
    build: {
      write: false,
      minify: false,
      rolldownOptions: {
        input: "/app/entry.ts",
        output: {
          codeSplitting: {
            groups: [
              {
                name: "start",
                test: (id) => id === "/app/app.ts",
                priority: 1,
              },
              {
                name: settingsChunks({
                  entry: "/app/entry.ts",
                  settings: SETTINGS,
                  routes: ROUTES,
                  start: ["/app/app.ts"],
                  doors: ["/app/door.ts"],
                  editor: EDITOR,
                }),
                includeDependenciesRecursively: false,
                priority: 0,
              },
            ],
          },
        },
      },
    },
  });
  const chunks = [result]
    .flat()
    .flatMap((part) => ("output" in part ? part.output : []))
    .filter((file): file is Rolldown.OutputChunk => file.type === "chunk");
  const holding = (id: string): Rolldown.OutputChunk => {
    const chunk = chunks.find(({ moduleIds }) => moduleIds.includes(id));
    if (chunk === undefined) throw new Error(`no file holds ${id}`);
    return chunk;
  };
  /** The files a lazy import loads beside what the start has loaded. */
  const opened = (id: string): readonly string[] => {
    const loaded = (root: Rolldown.OutputChunk): Set<Rolldown.OutputChunk> => {
      const files = new Set([root]);
      for (const file of files)
        for (const other of chunks)
          if (file.imports.includes(other.fileName)) files.add(other);
      return files;
    };
    const start = loaded(holding("/app/app.ts"));
    return [...loaded(holding(id))]
      .filter((file) => !start.has(file))
      .map((file) => file.name)
      .toSorted();
  };
  return { opened, holding };
}

describe("settingsChunks", () => {
  it("opens a page with its own file and the frame, and one part it shares", async () => {
    const { opened } = await bundle(APP);

    expect(opened(MODAL)).toEqual(["settings-frame"]);
    expect(opened(TAB)).toEqual(["settings-frame"]);
    expect(opened(GENERAL)).toEqual([
      "general-settings-panel",
      "settings-frame",
    ]);
    expect(opened(SHELL)).toEqual([
      "settings-computer-tabs",
      "settings-frame",
      "shell-settings-panel",
    ]);
    expect(opened(PROVIDERS)).toEqual([
      "providers-settings-panel",
      "settings-computer-tabs",
      "settings-frame",
    ]);
  });

  it("puts each module in the smallest file that all who need it load", async () => {
    const { holding } = await bundle(APP);

    expect(holding("/app/clock-hands.ts").name).toBe("general-settings-panel");
    expect(holding("/app/computer.ts").name).toBe("settings-computer-tabs");
    // Two pages, or a page and a part of it, with no file of their own.
    expect(holding("/app/row.ts").name).toBe("settings-frame");
    expect(holding("/app/accounts.ts").name).toBe("settings-frame");
  });

  it("leaves what another surface loads too out of Settings' files", async () => {
    const { opened, holding } = await bundle(APP);

    expect(holding("/app/list.ts").moduleIds).toEqual(["/app/list.ts"]);
    expect(opened("/app/history.ts")).toEqual(["history", "list"]);
  });

  it("fails the build when another lazy surface imports a page", async () => {
    await expect(
      bundle({ ...APP, "/app/history.ts": now(ALERTS) }),
    ).rejects.toThrow(
      `Loaded before Settings is opened, by an import outside it: ${ALERTS}`,
    );
  });

  it("fails the build when the start imports a panel below its page", async () => {
    await expect(
      bundle({
        ...APP,
        [GENERAL]: now(WRAPPED),
        [WRAPPED]: now("/app/row.ts"),
        "/app/button.ts": now(WRAPPED),
      }),
    ).rejects.toThrow(
      `In every window's start, by a static import: ${WRAPPED}`,
    );
  });

  it("lets the start hold Settings' definitions", async () => {
    await expect(
      bundle({
        ...APP,
        [DEFINITIONS]: now(),
        "/app/button.ts": now(DEFINITIONS),
      }),
    ).resolves.toBeDefined();
  });

  it("fails the build when the start holds the editor or its library", async () => {
    for (const part of [EDITOR, LIBRARY])
      await expect(
        bundle({ ...APP, [part]: now(), "/app/button.ts": now(part) }),
      ).rejects.toThrow(`In every window's start, by a static import: ${part}`);
  });

  it("fails the build when anything but a door loads Settings later", async () => {
    await expect(
      bundle({ ...APP, "/app/button.ts": { now: [], later: [ALERTS] } }),
    ).rejects.toThrow(
      `Only Settings' doors may load it: /app/button.ts imports ${ALERTS}`,
    );
  });
});
