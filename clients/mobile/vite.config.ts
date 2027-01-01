import { resolve } from "node:path";
import babel from "@rolldown/plugin-babel";
import { sentryVitePlugin } from "@sentry/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { defineConfig, type Plugin, type UserConfig } from "vite";
import { asciiOnlyOutput } from "../gui-app/vite/ascii-only-output";
import {
  devHostEndpoint,
  devStackPort,
  readDevStack,
} from "../gui-app/vite/dev-stack";
import { PDFJS_ASSET_DIR } from "../gui-app/src/components/epic-canvas/pdf-preview/pdf-asset-dir";
import { launchCover } from "../gui-app/vite/launch-cover";
import { pdfjsAssets } from "../gui-app/vite/pdfjs-assets";
import { sandboxAssets } from "../gui-app/vite/sandbox-assets";
import { unicodeLicense } from "../gui-app/vite/unicode-license";
import { DEV_ALLOW_LAN_BACKEND_ENV } from "../shared/platform/dev-backend-urls";
import { checkoutCommit } from "./scripts/checkout-commit";
import { iapKeyAsset, shippedIapFromEnv } from "./scripts/iap-key-asset";
import { resolveMobileEnvironment } from "./scripts/mobile-environment";
import { pageCsp } from "./scripts/page-csp";
import { phoneTiersAtEveryWidth } from "./scripts/phone-tier-css";
import { sentryDsnFromEnv } from "./scripts/sentry-dsn";
import {
  sentryReleaseFromEnv,
  sentryUploadOptionsFromEnv,
  sentryWorkerPluginOptions,
} from "./scripts/sentry-upload";
import { shippedConfig } from "./scripts/shipped-config";
import platformFloor from "./platform-floor.json";

const mobileRoot = __dirname;
const clientsRoot = resolve(mobileRoot, "..");
const guiAppRoot = resolve(clientsRoot, "gui-app");
const sharedRoot = resolve(clientsRoot, "shared");
const protocolRoot = resolve(clientsRoot, "..", "protocol");
const htmlSourceRoot = resolve(clientsRoot, "..", "packages", "html-source");

// The phone LAN lane serves the app over plain http, which is not a secure
// context, so WebKit omits `crypto.randomUUID`. Only that lane injects this.
const LAN_RANDOM_UUID_SHIM = `if (typeof crypto.randomUUID !== "function") {
  crypto.randomUUID = function () {
    var b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 15) | 64;
    b[8] = (b[8] & 63) | 128;
    var h = Array.prototype.map.call(b, function (x) {
      return (x + 256).toString(16).slice(1);
    });
    return h.slice(0, 4).join("") + "-" + h.slice(4, 6).join("") + "-" +
      h.slice(6, 8).join("") + "-" + h.slice(8, 10).join("") + "-" +
      h.slice(10).join("");
  };
}`;

function lanRandomUuidShim(): Plugin {
  return {
    name: "traycer-lan-random-uuid-shim",
    transformIndexHtml() {
      return [
        {
          tag: "script",
          children: LAN_RANDOM_UUID_SHIM,
          injectTo: "head-prepend",
        },
      ];
    },
  };
}

async function phoneDevConfig(): Promise<TraycerMobileBakedConfig> {
  const stack = await readDevStack(process.env);
  return {
    environment: "dev",
    authnBaseUrl: stack.authnBaseUrl,
    serverBaseUrl: stack.serverBaseUrl,
    // The dev loop's traycer-server is not behind IAP.
    iapAudience: "",
    signInUrl: stack.signInUrl,
    relayBaseUrl: stack.relayBaseUrl,
    // No pool in the dev loop: the shipped staging bundle is where the app
    // meets the pool.
    poolBaseUrl: "",
    webAppBaseUrl: null,
    hostLabel: stack.devHost.host.label,
    // The checked-in scheme both native projects register; dev builds are
    // never re-stamped.
    returnScheme: "traycer",
    // Off unless a developer exports the DSN deliberately - the one way to
    // verify reporting end to end from the dev loop. Events then land tagged
    // `environment: "dev"`.
    sentryDsn: sentryDsnFromEnv(process.env, "TRAYCER_MOBILE_SENTRY_DSN"),
    sentryRelease: sentryReleaseFromEnv("traycer-mobile", process.env),
    // The dev loop builds no release, so there is no build commit to name.
    buildCommit: "",
    devHost: stack.devHost,
  };
}

/**
 * The commit a shipped bundle tags its reports with. A miss never fails the
 * build, but a build that uploads sourcemaps is a release build, and its log
 * should say that its reports will carry no `commit` tag.
 */
function shippedBuildCommit(uploadsSourcemaps: boolean): string {
  const commit = checkoutCommit(mobileRoot);
  if (commit.length === 0 && uploadsSourcemaps) {
    console.warn(
      "[sentry] could not read the checkout's HEAD commit: reports from this build carry no `commit` tag",
    );
  }
  return commit;
}

export default defineConfig(async (): Promise<UserConfig> => {
  const environment = resolveMobileEnvironment(process.env.TRAYCER_MOBILE_ENV);
  const webOutDir = resolve(mobileRoot, "dist", "web");
  const sentryUpload = sentryUploadOptionsFromEnv(
    "traycer-mobile",
    process.env,
    webOutDir,
  );
  const iap = shippedIapFromEnv(environment, process.env);
  const config =
    environment === "dev"
      ? await phoneDevConfig()
      : shippedConfig(
          environment,
          {
            sentryDsn: sentryDsnFromEnv(
              process.env,
              "TRAYCER_MOBILE_SENTRY_DSN",
            ),
            sentryRelease: sentryReleaseFromEnv("traycer-mobile", process.env),
            buildCommit: shippedBuildCommit(sentryUpload !== null),
          },
          iap.audience,
          process.env.TRAYCER_MOBILE_WEB_APP_BASE_URL,
        );

  // The dev server (and its pid.json endpoint) exist only for the loopback
  // scaffolding; a shipped build neither serves nor needs a port. The
  // physical-device lane (`dev:ios:device`) overrides the bind address so a
  // phone on the same LAN can load the bundle; everything else stays on
  // loopback.
  let server: UserConfig["server"];
  if (environment === "dev") {
    const hostRaw = process.env.TRAYCER_DEV_VITE_HOST;
    const host =
      typeof hostRaw === "string" && hostRaw.trim().length > 0
        ? hostRaw.trim()
        : "127.0.0.1";
    server = {
      host,
      port: devStackPort(process.env),
      strictPort: true,
      // Tailwind adds every file it scans to the watcher, and half of
      // gui-app's are tests, which the app never loads.
      watch: { ignored: ["**/__tests__/**"] },
      // Pre-transform the app from its entry at server start instead of on
      // the first browser request: the entry pulls in effectively all of
      // gui-app through the react-compiler babel pass, which otherwise
      // makes the first page load of a fresh stack take tens of seconds.
      // Warmup shares the normal transform cache and module graph, so HMR,
      // invalidation, and every later request behave exactly as before —
      // nothing observes the request-triggered laziness, it only moves the
      // same work earlier.
      warmup: { clientFiles: ["./main.tsx"] },
    };
  }

  return {
    root: resolve(mobileRoot, "src", "web"),
    define: {
      __TRAYCER_MOBILE_CONFIG__: JSON.stringify(config),
    },
    plugins: [
      pageCsp(environment),
      // The native launch image's ground, in every theme.
      launchCover({ ground: "#09090b", ink: "#ffffff", script: null }),
      ...(config.devHost === null
        ? []
        : [devHostEndpoint(config.devHost.host.label)]),
      ...(environment === "dev" &&
      process.env[DEV_ALLOW_LAN_BACKEND_ENV] === "1"
        ? [lanRandomUuidShim()]
        : []),
      tanstackRouter({
        enableRouteGeneration: false,
        target: "react",
        quoteStyle: "double",
        semicolons: true,
        autoCodeSplitting: true,
        routeFileIgnorePattern: "__tests__|route-components|route-search",
        routesDirectory: resolve(guiAppRoot, "src", "routes"),
        generatedRouteTree: resolve(guiAppRoot, "src", "routeTree.gen.ts"),
      }),
      react(),
      phoneTiersAtEveryWidth(),
      ...(iap.key === null ? [] : [iapKeyAsset(iap.key)]),
      tailwindcss(),
      pdfjsAssets(PDFJS_ASSET_DIR),
      sandboxAssets(),
      unicodeLicense(),
      // Emitted JS as pure ASCII: one character above U+00FF makes the engine
      // keep a whole chunk's source as UTF-16 (see the plugin).
      asciiOnlyOutput(),
      babel({ presets: [reactCompilerPreset()] }).then((plugin) => ({
        ...plugin,
        enforce: "post" as const,
      })),
      // Uploads the hidden sourcemaps (and injects the debug ids + release
      // that let Sentry match an event to them), then DELETES the `.map`
      // files (`scripts/sentry-upload.ts`).
      ...(sentryUpload === null ? [] : [sentryVitePlugin(sentryUpload)]),
    ],
    // Worker bundles are separate builds that do not see `plugins`, and each
    // worker keeps its own copy of its source - the epic runtime runs several.
    // Uploading builds also stamp each worker chunk's debug id there, so the
    // page build's upload sends worker maps too (`scripts/sentry-upload.ts`).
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
      // The oldest WebViews the app runs on (`platform-floor.json`); syntax
      // above them is lowered, and a WKWebView is the Safari of its iOS.
      target: [
        `safari${platformFloor.ios}`,
        `chrome${platformFloor.androidWebView}`,
      ],
      emptyOutDir: true,
      outDir: webOutDir,
      rolldownOptions: {
        // With rolldown 1.5's redundant-chunk-load pass on, the entry script
        // grows to 22 MB and `asciiOnlyOutput` fails in `parseSync`. With it
        // off the entry stays near 1.5 MB.
        experimental: {
          chunkOptimization: { avoidRedundantChunkLoads: false },
        },
      },
      // Sourcemaps ONLY when an upload is configured: `"hidden"` (no
      // `sourceMappingURL` comment) so the WebView never fetches them, and the
      // upload plugin above removes the files once Sentry has them. With no
      // upload there is nothing to emit them FOR - and every `.map` left in
      // `dist/web` would ship in the app.
      sourcemap: sentryUpload === null ? false : "hidden",
    },
    server,
  };
});
