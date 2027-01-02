import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import babel from "@rolldown/plugin-babel";
import { sentryVitePlugin } from "@sentry/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { defineConfig, type Connect, type Plugin, type UserConfig } from "vite";
import { artifactPages as artifactPagesServer } from "../gui-app/vite/artifact-pages";
import { asciiOnlyOutput } from "../gui-app/vite/ascii-only-output";
import {
  bundledBuildReload,
  resolveBundledDevelopment,
} from "../gui-app/vite/bundled-build-reload";
import {
  devHostEndpoint,
  devStackPort,
  readDevStack,
} from "../gui-app/vite/dev-stack";
import { webPdfjsAssetDir } from "../gui-app/src/components/epic-canvas/pdf-preview/pdf-asset-dir";
import { pdfjsAssets, pdfjsVersion } from "../gui-app/vite/pdfjs-assets";
import { sandboxAssets } from "../gui-app/vite/sandbox-assets";
import { unicodeLicense } from "../gui-app/vite/unicode-license";
import platformFloor from "../mobile/platform-floor.json";
import { checkoutCommit } from "../mobile/scripts/checkout-commit";
import { sentryDsnFromEnv } from "../mobile/scripts/sentry-dsn";
import {
  sentryReleaseFromEnv,
  sentryUploadOptionsFromEnv,
  sentryWorkerPluginOptions,
} from "../mobile/scripts/sentry-upload";
import { noSourceMapsLeft } from "./scripts/no-source-maps";
import { importMapOf, loadingScreenFirst } from "./scripts/import-map";
import {
  DEV_SCRIPT_NONCE,
  pageHeaders,
  type PageHeaders,
} from "./scripts/page-headers";
import { joinedGrammars } from "./scripts/joined-grammars";
import { joinedStartFiles } from "./scripts/start-files";
import { listedTaskPageFiles } from "./scripts/task-page-files";
import {
  resolveWebEnvironment,
  shippedConfig,
  type CrashReportBuild,
} from "./scripts/shipped-config";

/**
 * Where a contributor runs the app against the deployed servers
 * (`TRAYCER_WEB_ENV=production bun run dev`): `http://localhost:5317`, one
 * fixed address, because the sign-in server allows exactly this one.
 */
const CONTRIBUTOR_SERVER = { host: "localhost", port: 5317 } as const;

const webRoot = import.meta.dirname;
const clientsRoot = resolve(webRoot, "..");
const guiAppRoot = resolve(clientsRoot, "gui-app");
const sharedRoot = resolve(clientsRoot, "shared");
const protocolRoot = resolve(clientsRoot, "..", "protocol");
const htmlSourceRoot = resolve(clientsRoot, "..", "packages", "html-source");
const outDir = resolve(webRoot, "dist");

const APP = resolve(webRoot, "src", "app.tsx");
const TASK_PAGE = [
  "epic-tabs/epic-surface.tsx",
  "epic-canvas/surface-host/hosted-chat-surfaces.tsx",
].map((file) => resolve(guiAppRoot, "src", "components", file));

/** What a browser always loads, in the order it does (`joinedStartFiles`). */
export const START_ROOTS: ReadonlyArray<string> = [
  resolve(webRoot, "src", "index.html"),
  APP,
  // The app warms it as soon as it is idle.
  ...TASK_PAGE,
];

/** Loads the code grammars (`joinedGrammars`). */
export const HIGHLIGHTER = resolve(
  guiAppRoot,
  "src/markdown/shiki-highlighter.ts",
);

async function devConfig(
  crashReports: CrashReportBuild,
): Promise<TraycerWebBakedConfig> {
  const stack = await readDevStack(process.env);
  return {
    environment: "dev",
    ...stack,
    // No pool in the dev loop: the staging build is where the app meets it.
    poolBaseUrl: "",
    webAppOrigin: null,
    hostRepairVersion: null,
    artifactPages: null,
    ...crashReports,
  };
}

/**
 * Sends the page rules from Vite's own servers, ahead of every other answer:
 * `server.headers` misses the files our plugins serve. `released` is what the
 * build writes beside its files for the server that serves them. Both take the
 * built page's import map, which the page rules name by its hash.
 */
function sendPageHeaders(
  served: (importMap: string | null) => PageHeaders,
  released: ((importMap: string) => PageHeaders) | null,
): Plugin {
  const sender = (headers: PageHeaders): Connect.NextHandleFunction => {
    return (request, response, next) => {
      const path = (request.url ?? "/").split("?")[0];
      const entry = headers.paths.find((candidate) => candidate.path === path);
      response.setHeaders(
        new Map(Object.entries(entry?.headers ?? headers.default)),
      );
      next();
    };
  };
  return {
    name: "traycer-web-page-headers",
    enforce: "pre",
    configureServer(server) {
      server.middlewares.use(sender(served(null)));
    },
    configurePreviewServer(server) {
      const { root, build } = server.config;
      const page = readFileSync(resolve(root, build.outDir, "index.html"));
      server.middlewares.use(sender(served(importMapOf(page.toString()))));
    },
    generateBundle: {
      // After Vite has written the page.
      order: "post",
      handler(_options, bundle) {
        if (released === null) return;
        const page = bundle["index.html"];
        if (page?.type !== "asset") throw new Error("The build has no page");
        page.source = loadingScreenFirst(page.source.toString());
        this.emitFile({
          type: "asset",
          fileName: "page-headers.json",
          source: JSON.stringify(released(importMapOf(page.source)), null, 2),
        });
        // Only the copy inside the page is read.
        delete bundle["importmap.json"];
      },
    },
  };
}

export default defineConfig(async ({ command, isPreview }) => {
  const environment = resolveWebEnvironment(process.env.TRAYCER_WEB_ENV);
  const bundledDevelopment = resolveBundledDevelopment(
    environment,
    process.env.TRAYCER_GUI_MODE,
  );
  const sentryUpload = sentryUploadOptionsFromEnv(
    "traycer-web",
    process.env,
    outDir,
  );
  const crashReports: CrashReportBuild = {
    sentryDsn: sentryDsnFromEnv(process.env, "TRAYCER_WEB_SENTRY_DSN"),
    sentryRelease: sentryReleaseFromEnv("traycer-web", process.env),
    buildCommit: environment === "dev" ? "" : checkoutCommit(webRoot),
  };
  const baseConfig =
    environment === "dev"
      ? await devConfig(crashReports)
      : shippedConfig(environment, crashReports);
  // The launcher gives a dev run its own free port.
  const address =
    environment === "dev"
      ? { host: "127.0.0.1", port: devStackPort(process.env) }
      : CONTRIBUTOR_SERVER;
  // Vite's dev server needs the dev rules whichever servers the page talks to.
  const servedAs =
    command === "serve" && isPreview !== true ? "dev" : environment;
  const servedOrigin = `http://${address.host}:${address.port}`;
  const config: TraycerWebBakedConfig = {
    ...baseConfig,
    // This server is the folder pages' site too, whichever servers the page
    // talks to: the real site talks to our own app alone.
    artifactPages:
      servedAs === "dev"
        ? `http://*.localhost:${address.port}`
        : baseConfig.artifactPages,
  };
  const { webAppOrigin, artifactPages } = config;

  const userConfig: UserConfig = {
    root: resolve(webRoot, "src"),
    define: {
      __TRAYCER_WEB_CONFIG__: JSON.stringify(config),
      // On its own as well, so that a shipped build reads a literal `null`
      // here and drops the dev discovery with its chunk (`src/app.tsx`).
      "__TRAYCER_WEB_CONFIG__.devHost": JSON.stringify(config.devHost),
      // Read by gui-app's runtime worker, which the page's setting in
      // `src/main.tsx` does not reach.
      __TRAYCER_JITLESS_ZOD__: "true",
    },
    html: { cspNonce: servedAs === "dev" ? DEV_SCRIPT_NONCE : undefined },
    plugins: [
      // First: nothing else may answer on an artifact's address.
      ...(servedAs === "dev"
        ? [artifactPagesServer({ appOrigin: servedOrigin })]
        : []),
      sendPageHeaders(
        (importMap) =>
          pageHeaders({
            environment: servedAs,
            origin: servedOrigin,
            artifactPages,
            importMap,
          }),
        // Vite's own server writes no files, and has no released rules.
        webAppOrigin === null || servedAs === "dev"
          ? null
          : (importMap) =>
              pageHeaders({
                environment,
                origin: webAppOrigin,
                artifactPages,
                importMap,
              }),
      ),
      ...(config.devHost === null
        ? []
        : [devHostEndpoint(config.devHost.host.label)]),
      ...(bundledDevelopment
        ? bundledBuildReload(resolve(outDir, "index.html"))
        : []),
      tanstackRouter({
        target: "react",
        quoteStyle: "double",
        semicolons: true,
        autoCodeSplitting: true,
        routeFileIgnorePattern: "__tests__|route-components|route-search",
        routesDirectory: resolve(guiAppRoot, "src", "routes"),
        // Splitting needs route generation on: the plugin splits only the files
        // it listed while generating, and says nothing when it listed none.
        // Nothing reads the tree written here. The app imports gui-app's
        // committed one, which this build must not rewrite, least of all while
        // desktop's build writes it too.
        generatedRouteTree: resolve(
          webRoot,
          "node_modules",
          ".routeTree.gen.ts",
        ),
      }),
      react(),
      tailwindcss(),
      pdfjsAssets(webPdfjsAssetDir(pdfjsVersion)),
      sandboxAssets(),
      unicodeLicense(),
      // The development build trades the page's speed for its own.
      bundledDevelopment
        ? null
        : joinedStartFiles({
            base: resolve(clientsRoot, ".."),
            roots: START_ROOTS,
          }),
      bundledDevelopment
        ? null
        : listedTaskPageFiles({ app: APP, taskPage: TASK_PAGE }),
      joinedGrammars(HIGHLIGHTER),
      // Emitted JS as pure ASCII: one character above U+00FF makes the engine
      // keep a whole chunk's source as UTF-16 (see the plugin).
      asciiOnlyOutput(),
      babel({ presets: [reactCompilerPreset()] }).then((plugin) => ({
        ...plugin,
        enforce: "post" as const,
      })),
      // Uploads the hidden source maps and then deletes them
      // (`clients/mobile/scripts/sentry-upload.ts`).
      ...(sentryUpload === null
        ? []
        : [sentryVitePlugin(sentryUpload), noSourceMapsLeft(outDir)]),
    ],
    // Worker bundles are separate builds that do not see `plugins`.
    worker: {
      plugins: () => [
        asciiOnlyOutput(),
        ...(sentryUpload === null
          ? []
          : [sentryVitePlugin(sentryWorkerPluginOptions(sentryUpload))]),
      ],
    },
    resolve: {
      alias: {
        "@traycer/protocol/utils": resolve(protocolRoot, "utils"),
        "@traycer/protocol": resolve(protocolRoot, "src"),
        "@traycer/html-source": resolve(htmlSourceRoot, "src", "index.ts"),
        "@traycer-clients/gui-app": guiAppRoot,
        "@traycer-clients/shared": sharedRoot,
        "@": resolve(guiAppRoot, "src"),
      },
    },
    build: {
      // The oldest browsers the app runs in (`clients/mobile/platform-floor.json`).
      target: [
        `safari${platformFloor.ios}`,
        `chrome${platformFloor.androidWebView}`,
        `firefox${platformFloor.firefox}`,
      ],
      emptyOutDir: true,
      outDir,
      // Never `/assets/*`: the dashboard serves that path on the same address.
      assetsDir: "app-assets",
      // A file's name holds a hash of its content, and a file names those it
      // imports. Without this, one changed line renames every file above it, and
      // a returning browser downloads nearly the whole app after each release.
      // With it, files name each other by lasting names, and a map in the page
      // says which file each name is now.
      chunkImportMap: true,
      rolldownOptions: {
        // With rolldown 1.5's redundant-chunk-load pass on, the entry script
        // grows to 22 MB and `asciiOnlyOutput` fails in `parseSync`. With it
        // off the entry stays near 1.5 MB.
        experimental: {
          chunkOptimization: { avoidRedundantChunkLoads: false },
        },
      },
      // The bundled development build favors rebuild speed and debuggability.
      minify: bundledDevelopment ? false : undefined,
      // Otherwise only for an upload, and never named in a published file.
      sourcemap:
        bundledDevelopment || (sentryUpload === null ? false : "hidden"),
    },
    server: {
      ...address,
      strictPort: true,
      // The app's module graph goes through the react-compiler babel pass,
      // which otherwise makes the first page load take tens of seconds.
      // Tailwind adds every file it scans to the watcher, and half of
      // gui-app's are tests, which the app never loads.
      watch: { ignored: ["**/__tests__/**"] },
      warmup: { clientFiles: ["./app.tsx"] },
    },
    preview: { ...address, strictPort: true },
  };
  return userConfig;
});
