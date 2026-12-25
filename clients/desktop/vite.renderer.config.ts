import { sentryVitePlugin } from "@sentry/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { resolve } from "path";
import {
  defineConfig,
  normalizePath,
  type HtmlTagDescriptor,
  type Rolldown,
  type UserConfig,
} from "vite";
import { asciiOnlyOutput } from "../gui-app/vite/ascii-only-output";
import { pdfjsAssets } from "../gui-app/vite/pdfjs-assets";
import { sandboxAssets } from "../gui-app/vite/sandbox-assets";
import { unicodeLicense } from "../gui-app/vite/unicode-license";
import { reactCompilerPlugin } from "./scripts/react-compiler-plugin";
import { CONTENT_SECURITY_POLICY } from "./src/shared/content-security-policy";

const rendererEnvPrefix = [
  "VITE_APP_",
  "VITE_DESKTOP_",
  "VITE_DEV_CLOUD_UI_BASE_URL",
  "VITE_DEV_DESKTOP_SLOT",
  "VITE_POSTHOG_KEY",
  "VITE_TRAYCER_OSS_REPO",
  "VITE_TRAYCER_SIGN_IN_URL",
];

type OutputBundle = Rolldown.OutputBundle;

function chunkOf(bundle: OutputBundle, module: string): Rolldown.OutputChunk {
  for (const output of Object.values(bundle)) {
    if (output.type === "chunk" && output.moduleIds.includes(module))
      return output;
  }
  throw new Error(`No renderer file holds ${module}, which the page preloads`);
}

/**
 * The file of `start`, every file it imports, directly or not, and their
 * stylesheets.
 */
function staticFiles(
  bundle: OutputBundle,
  start: Rolldown.OutputChunk,
): ReadonlySet<string> {
  const files = new Set<string>();
  const add = (chunk: Rolldown.OutputChunk): void => {
    if (files.has(chunk.fileName)) return;
    files.add(chunk.fileName);
    for (const fileName of chunk.viteMetadata?.importedCss ?? [])
      files.add(fileName);
    for (const fileName of chunk.imports) {
      const imported = bundle[fileName];
      if (imported?.type === "chunk") add(imported);
    }
  };
  add(start);
  return files;
}

/**
 * Desktop renderer Vite config.
 *
 * Builds `src/renderer-shell/index.html` + `src/renderer-shell/main.tsx` into
 * `dist/renderer/`. The renderer consumes `@traycer-clients/gui-app` as a
 * workspace library - there is no separate `gui-app` build step - so this
 * config mirrors the plugin chain that `gui-app` itself previously required
 * (TanStack Router codegen, React + compiler preset, Tailwind v4). Aliases
 * route `@/…` into `gui-app/src` so `gui-app`'s internal imports resolve in
 * the desktop build.
 */
export default defineConfig((): UserConfig => {
  const noWatch = process.env.TRAYCER_DESKTOP_NO_WATCH === "1";
  const port = Number(process.env.PORT) || 5173;
  const guiAppRoot = resolve(__dirname, "..", "gui-app");
  const sharedRoot = resolve(__dirname, "..", "shared");
  const protocolRoot = resolve(__dirname, "..", "..", "protocol");
  const htmlSourceRoot = resolve(
    __dirname,
    "..",
    "..",
    "packages",
    "html-source",
  );
  const rendererApp = normalizePath(
    resolve(__dirname, "src", "renderer-shell", "renderer-app.tsx"),
  );
  // The pages a window can start on: a task, or the Start Page, whose code
  // comes in two halves.
  const firstPages = [
    "src/components/epic-tabs/epic-surface.tsx",
    "src/components/home/landing-draft-surface.tsx",
    "src/providers/draft-surface-provider.tsx",
  ].map((page) => normalizePath(resolve(guiAppRoot, page)));
  // Each root takes its static dependencies, except those already taken
  // by a higher-priority root. Keeping those trees together avoids splitting
  // cycles while giving Chromium several scripts to compile in parallel.
  const startupRoots = [
    [
      "startup-markdown",
      resolve(guiAppRoot, "src/markdown/traycer-markdown.tsx"),
    ],
    [
      "startup-composer",
      resolve(guiAppRoot, "src/components/chat/composer/chat-composer.tsx"),
    ],
    [
      "startup-chat-tile",
      resolve(guiAppRoot, "src/components/epic-canvas/renderers/chat-tile.tsx"),
    ],
    [
      "startup-settings",
      resolve(guiAppRoot, "src/components/settings/settings-modal-content.tsx"),
    ],
    ["renderer-app", rendererApp],
  ] as const;

  return {
    root: resolve(__dirname, "src", "renderer-shell"),
    base: "./",
    publicDir: false,
    envPrefix: rendererEnvPrefix,
    plugins: [
      // Inject the CSP <meta> from the single shared directive list
      // (src/shared/content-security-policy.ts) so it can never drift from the
      // response-header CSP in electron-main/app/security.ts.
      {
        name: "traycer-inject-csp-meta",
        transformIndexHtml(): HtmlTagDescriptor[] {
          return [
            {
              tag: "meta",
              attrs: {
                "http-equiv": "Content-Security-Policy",
                content: CONTENT_SECURITY_POLICY,
              },
              injectTo: "head-prepend",
            },
          ];
        },
      },
      {
        name: "traycer-preload-renderer-app",
        transformIndexHtml: {
          order: "post",
          handler(_html, { bundle }): HtmlTagDescriptor[] {
            if (bundle === undefined) return [];
            // The page has its own script and what that imports already.
            const entry = Object.values(bundle).find(
              (output) => output.type === "chunk" && output.isEntry,
            );
            const onPage =
              entry?.type === "chunk"
                ? staticFiles(bundle, entry)
                : new Set<string>();
            // Fetched and compiled alongside preference IPC, each file run only
            // when it is imported. The app with all it imports comes first, as
            // the first picture waits for it: a file missing here is asked for
            // only once the preferences are open. Then the pages: fetched when
            // its tab is drawn, the one in front would queue behind everything
            // the starting window does.
            const files = new Set<string>();
            for (const module of [rendererApp, ...firstPages]) {
              for (const fileName of staticFiles(
                bundle,
                chunkOf(bundle, module),
              ))
                if (!onPage.has(fileName)) files.add(fileName);
            }
            return [...files].map((fileName) => ({
              tag: "link",
              attrs: {
                ...(fileName.endsWith(".css")
                  ? { rel: "preload", as: "style" }
                  : { rel: "modulepreload" }),
                crossorigin: true,
                href: `./${fileName}`,
              },
              injectTo: "head",
            }));
          },
        },
      },
      tanstackRouter({
        target: "react",
        quoteStyle: "double",
        semicolons: true,
        autoCodeSplitting: true,
        routeFileIgnorePattern: "__tests__|route-components|route-search",
        routesDirectory: resolve(guiAppRoot, "src", "routes"),
        generatedRouteTree: resolve(guiAppRoot, "src", "routeTree.gen.ts"),
      }),
      react(),
      tailwindcss(),
      pdfjsAssets(),
      sandboxAssets(),
      unicodeLicense(),
      // Emitted JS as pure ASCII: one character above U+00FF makes the engine
      // keep a whole chunk's source as UTF-16 (see the plugin).
      asciiOnlyOutput(),
      // CI's `build` check and the dev server (`scripts/dev/dev-stack.cjs`)
      // set TRAYCER_REACT_COMPILER_CACHE_DIR and compile only the modules that
      // changed; a release build leaves it unset and compiles every module.
      reactCompilerPlugin({
        compilerOptions: {},
        cacheDir: process.env.TRAYCER_REACT_COMPILER_CACHE_DIR,
        keyFiles: [__filename, resolve(__dirname, "..", "..", "bun.lock")],
      }).then((plugin) => ({ ...plugin, enforce: "post" as const })),
      sentryVitePlugin({
        org: process.env.SENTRY_ORG,
        project: process.env.SENTRY_PROJECT,
        authToken: process.env.SENTRY_AUTH_TOKEN,
        disable: !process.env.SENTRY_AUTH_TOKEN || !process.env.SENTRY_ORG,
      }),
    ],
    // Worker bundles are separate builds that do not see `plugins`, and each
    // worker keeps its own copy of its source - the epic runtime runs several.
    worker: {
      plugins: () => [asciiOnlyOutput()],
    },
    resolve: {
      alias: {
        "@": resolve(guiAppRoot, "src"),
        // Before the bare entry: vite takes the first alias that matches.
        "@traycer-clients/gui-app/preferences": resolve(
          guiAppRoot,
          "preferences.ts",
        ),
        "@traycer-clients/gui-app": resolve(guiAppRoot, "index.ts"),
        "@traycer-clients/shared": sharedRoot,
        // Cross-workspace imports that gui-app makes at runtime - the
        // tsconfig `paths` entries cover type-checking, but vite needs
        // explicit aliases so dependency pre-bundling can resolve them.
        // The `utils` entry must precede the bare `@traycer/protocol`
        // entry so vite matches the longer prefix first.
        "@traycer/protocol/utils": resolve(protocolRoot, "utils"),
        "@traycer/protocol": resolve(protocolRoot, "src"),
        "@traycer/html-source": resolve(htmlSourceRoot, "src", "index.ts"),
      },
    },
    build: {
      emptyOutDir: true,
      outDir: resolve(__dirname, "dist", "renderer"),
      sourcemap: "hidden",
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              // The entry must open preferences before any persisted stores
              // run. Give it first claim on every shared dependency.
              {
                name: "preferences",
                tags: ["$initial"],
                priority: startupRoots.length + 1,
              },
              ...startupRoots.map(([name, root], index) => ({
                name,
                test: (id: string) => id === normalizePath(root),
                priority: startupRoots.length - index,
              })),
            ],
          },
        },
      },
    },
    server: {
      host: "127.0.0.1",
      port,
      strictPort: true,
      // `make dev-desktop ARGS=--no-watch` sets this so the renderer
      // freezes alongside the host watcher: no HMR socket and no file
      // watcher, so UI edits never reload the Electron window until a
      // manual restart. Default dev keeps live reload (`hmr: true`).
      hmr: noWatch ? false : true,
      // Tailwind adds every file it scans to the watcher, and half of gui-app's
      // are tests, which the app never loads.
      watch: noWatch ? null : { ignored: ["**/__tests__/**"] },
      // Stand-in soundtrack stems served from outside every repository
      // (`gui-app/src/lib/soundtrack/dev-manifest.ts`). Same origin, because the
      // renderer's CSP admits no other plain-http origin and a plain file server
      // sends no CORS headers. The dev server only: a build has no proxy.
      proxy: {
        "/__soundtrack-dev": {
          target: "http://localhost:8765",
          rewrite: (path) => path.replace(/^\/__soundtrack-dev/, ""),
        },
      },
    },
  };
});
