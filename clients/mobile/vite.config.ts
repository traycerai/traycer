import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import babel from "@rolldown/plugin-babel";
import { sentryVitePlugin } from "@sentry/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { defineConfig, type Connect, type Plugin, type UserConfig } from "vite";
import { asciiOnlyOutput } from "../gui-app/vite/ascii-only-output";
import { pdfjsAssets } from "../gui-app/vite/pdfjs-assets";
import { sandboxAssets } from "../gui-app/vite/sandbox-assets";
import { sanitizeDevDesktopSlot } from "../shared/platform/dev-desktop-slot";
import {
  DEV_ALLOW_LAN_BACKEND_ENV,
  devRelayBaseUrlFromEnv,
} from "../shared/platform/dev-backend-urls";
import {
  BUNDLED_BUILD_META_NAME,
  bundledBuildIdFromHtml,
  bundledBuildReloadClient,
  resolveBundledDevelopment,
} from "./scripts/bundled-build-reload";
import { checkoutCommit } from "./scripts/checkout-commit";
import { sentryDsnFromEnv } from "./scripts/sentry-dsn";
import {
  sentryUploadOptionsFromEnv,
  sentryWorkerPluginOptions,
} from "./scripts/sentry-upload";

// Dev-server endpoint that re-reads the host's pid.json on every request. The
// baked define config only captures the host port as of Vite startup; the dev
// host allocates a fresh port each stack restart and often comes up AFTER
// Vite has read the previous run's file, so the client must be able to ask
// for the current address at runtime.
//
// BROWSER-TESTING SCAFFOLDING: this exists only for driving the web entry
// against a local `make dev-desktop` host. The shipped mobile client reaches
// remote hosts through real host discovery and must not depend on this.
const DEV_HOST_PATH = "/__traycer/dev-host";
const BUNDLED_BUILD_PATH = "/__traycer/bundled-build";
const GUI_MODE_ENV = "TRAYCER_GUI_MODE";
/** Mirrors the desktop's baked value (`clients/desktop/src/config.ts`). */
const RELAY_BASE_URL = "wss://relay.traycer.ai/attach";

/**
 * Deployed backend sets for shipped bundles, selected with
 * `TRAYCER_MOBILE_ENV=staging|production` (default: `dev`, the loopback
 * scaffolding below). The values mirror the desktop's `config.ts` and the
 * host's `set-deploy-target` targets — these three endpoints move together.
 * A shipped bundle bakes its environment as a literal, so a stray env var
 * cannot repoint an installed app; only the dev config reads `TRAYCER_DEV_*`
 * overrides.
 */
const SHIPPED_ENVIRONMENTS = {
  staging: {
    authnBaseUrl: "https://authn.dev.traycer.ai",
    // The host's staging `traycerServerBaseUrl`. Fronted by IAP, so a call
    // carrying only the user bearer is refused there: a staging build turns
    // its sandbox surfaces off (`SANDBOXES_UNAVAILABLE_IN_STAGING`, set in
    // `src/web/main.tsx`) rather than sending calls that cannot pass.
    serverBaseUrl: "https://server.dev.traycer.ai",
    cloudUiBaseUrl: "https://dev.traycer.ai",
    relayBaseUrl: "wss://relay.dev.traycer.ai/attach",
  },
  production: {
    authnBaseUrl: "https://authn.traycer.ai",
    serverBaseUrl: "https://server.traycer.ai",
    cloudUiBaseUrl: "https://traycer.ai",
    relayBaseUrl: RELAY_BASE_URL,
  },
} as const;

/**
 * Per-lane sign-in return scheme. The iOS release workflow stamps the staging
 * app into a SEPARATE identity (bundle id `ai.traycer.app.ios.staging` + this
 * URL scheme) so both lanes install side by side and the browser's sign-in
 * return reopens the right app; the baked value and the stamped scheme move
 * together - change one, change both (release-mobile-ios.yaml, "Stamp staging
 * app identity"). A staging bundle built locally in Xcode keeps the
 * checked-in `traycer` scheme, so its sign-in return cannot come back - use
 * the dev loop for local work.
 */
const SHIPPED_RETURN_SCHEMES = {
  staging: "traycer-staging",
  production: "traycer",
} as const;

type MobileEnvironment = "dev" | keyof typeof SHIPPED_ENVIRONMENTS;

function resolveMobileEnvironment(): MobileEnvironment {
  const raw = process.env.TRAYCER_MOBILE_ENV;
  if (raw === undefined || raw.trim().length === 0 || raw === "dev") {
    return "dev";
  }
  if (raw === "staging" || raw === "production") {
    return raw;
  }
  throw new Error(
    `TRAYCER_MOBILE_ENV must be dev, staging or production (got "${raw}")`,
  );
}

function shippedConfig(
  environment: keyof typeof SHIPPED_ENVIRONMENTS,
  crashReporting: Pick<
    TraycerMobileBakedConfig,
    "sentryDsn" | "sentryRelease" | "buildCommit"
  >,
): TraycerMobileBakedConfig {
  const backends = SHIPPED_ENVIRONMENTS[environment];
  return {
    environment,
    authnBaseUrl: backends.authnBaseUrl,
    serverBaseUrl: backends.serverBaseUrl,
    signInUrl: new URL("/sign-in", backends.cloudUiBaseUrl).toString(),
    relayBaseUrl: backends.relayBaseUrl,
    // Authn shows this on the device-flow approval page as who is asking.
    hostLabel: "Traycer Mobile",
    returnScheme: SHIPPED_RETURN_SCHEMES[environment],
    sentryDsn: crashReporting.sentryDsn,
    sentryRelease: crashReporting.sentryRelease,
    buildCommit: crashReporting.buildCommit,
    // No loopback host to dial: the shipped client discovers hosts through
    // the registry (`remoteFetcher={null}` → gui-app's default fetcher).
    devHost: null,
  };
}

interface DevHostPid {
  readonly hostId: string;
  readonly version: string;
  readonly websocketUrl: string;
}

const mobileRoot = __dirname;
const clientsRoot = resolve(mobileRoot, "..");
const guiAppRoot = resolve(clientsRoot, "gui-app");
const sharedRoot = resolve(clientsRoot, "shared");
const protocolRoot = resolve(clientsRoot, "..", "protocol");
const htmlSourceRoot = resolve(clientsRoot, "..", "packages", "html-source");

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${name} is required for the GUI App dev server`);
  }
  return value.trim();
}

function parseHttpBaseUrl(name: string, raw: string): string {
  const url = new URL(raw);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`${name} must use http or https`);
  }
  return url.origin;
}

function devHostPidPath(slot: string): string {
  return join(homedir(), ".traycer", "host", "dev-runs", slot, "pid.json");
}

async function readDevHost(slot: string): Promise<DevHostPid> {
  const pidPath = devHostPidPath(slot);
  const deadline = Date.now() + 30_000;
  let raw: string | null = null;
  while (raw === null && Date.now() < deadline) {
    try {
      raw = readFileSync(pidPath, "utf8");
    } catch (error) {
      if (!isMissingFile(error)) throw error;
      await new Promise((resolveWait) => setTimeout(resolveWait, 200));
    }
  }
  if (raw === null) {
    throw new Error(`Timed out waiting for host metadata at ${pidPath}`);
  }
  return parseDevHostPid(raw, pidPath);
}

function parseDevHostPid(raw: string, pidPath: string): DevHostPid {
  const parsed: unknown = JSON.parse(raw);
  if (parsed === null || typeof parsed !== "object") {
    throw new Error(`Invalid host metadata at ${pidPath}`);
  }
  const record = parsed as Record<string, unknown>;
  const hostId = record.hostId;
  const version = record.version;
  const websocketUrl = record.websocketUrl;
  if (
    typeof hostId !== "string" ||
    hostId.length === 0 ||
    typeof version !== "string" ||
    version.length === 0 ||
    typeof websocketUrl !== "string" ||
    websocketUrl.length === 0
  ) {
    throw new Error(`Incomplete host metadata at ${pidPath}`);
  }
  const parsedWebsocketUrl = new URL(websocketUrl);
  if (
    parsedWebsocketUrl.protocol !== "ws:" &&
    parsedWebsocketUrl.protocol !== "wss:"
  ) {
    throw new Error(`Host metadata at ${pidPath} has a non-WebSocket URL`);
  }
  return { hostId, version, websocketUrl };
}

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function devHostMiddleware(slot: string): Connect.SimpleHandleFunction {
  return (_request, response) => {
    const pidPath = devHostPidPath(slot);
    let host: DevHostPid;
    try {
      host = parseDevHostPid(readFileSync(pidPath, "utf8"), pidPath);
    } catch {
      response.statusCode = 503;
      response.end();
      return;
    }
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify(host));
  };
}

function devHostEndpoint(slot: string): Plugin {
  const middleware = devHostMiddleware(slot);
  return {
    name: "traycer-dev-host-endpoint",
    configureServer(server) {
      server.middlewares.use(DEV_HOST_PATH, middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(DEV_HOST_PATH, middleware);
    },
  };
}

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

function bundledBuildReload(): readonly Plugin[] {
  const indexPath = resolve(mobileRoot, "dist", "web", "index.html");
  return [
    {
      name: "traycer-bundled-build-marker",
      apply: "build",
      transformIndexHtml() {
        const buildId = randomUUID();
        return [
          {
            tag: "meta",
            attrs: { name: BUNDLED_BUILD_META_NAME, content: buildId },
            injectTo: "head",
          },
          {
            tag: "script",
            children: bundledBuildReloadClient(buildId, BUNDLED_BUILD_PATH),
            injectTo: "head",
          },
        ];
      },
    },
    {
      name: "traycer-bundled-build-endpoint",
      apply: "serve",
      configurePreviewServer(server) {
        server.middlewares.use(BUNDLED_BUILD_PATH, (_request, response) => {
          try {
            const buildId = bundledBuildIdFromHtml(
              readFileSync(indexPath, "utf8"),
            );
            if (buildId === null) throw new Error("Missing bundled build ID");
            response.statusCode = 200;
            response.setHeader("Cache-Control", "no-store");
            response.setHeader("Content-Type", "text/plain; charset=utf-8");
            response.end(buildId);
          } catch {
            response.statusCode = 503;
            response.end();
          }
        });
      },
    },
  ];
}

async function guiAppDevConfig(): Promise<TraycerMobileBakedConfig> {
  const rawSlot = requiredEnv("DEV_DESKTOP_SLOT");
  const slot = sanitizeDevDesktopSlot(rawSlot);
  if (slot.length === 0) {
    throw new Error("DEV_DESKTOP_SLOT must contain a usable slot name");
  }
  const authnBaseUrl = parseHttpBaseUrl(
    "TRAYCER_DEV_AUTHN_BASE_URL",
    requiredEnv("TRAYCER_DEV_AUTHN_BASE_URL"),
  );
  const cloudUiBaseUrl = parseHttpBaseUrl(
    "TRAYCER_DEV_CLOUD_UI_BASE_URL",
    requiredEnv("TRAYCER_DEV_CLOUD_UI_BASE_URL"),
  );
  // Not required, unlike the two above: only the sandbox surfaces read it.
  // The dev run sets it to its own traycer-server (`ports.server` in
  // `run.json`, which `dev-android.ts` tunnels with every other run port);
  // outside a run it falls back to the host's own dev default
  // (`traycer-host/src/config.ts`).
  const serverBaseUrlRaw = process.env.TRAYCER_DEV_SERVER_BASE_URL;
  const serverBaseUrl = parseHttpBaseUrl(
    "TRAYCER_DEV_SERVER_BASE_URL",
    serverBaseUrlRaw === undefined || serverBaseUrlRaw.trim().length === 0
      ? "http://localhost:5010"
      : serverBaseUrlRaw,
  );
  const host = await readDevHost(slot);
  return {
    environment: "dev",
    authnBaseUrl,
    serverBaseUrl,
    signInUrl: new URL("/sign-in", cloudUiBaseUrl).toString(),
    // Same dev-gated posture as the desktop's `config.ts`: the shipped relay
    // endpoint unless this run exports its own (`make dev-remote` does). This
    // config only ever builds in dev, so the environment argument is fixed.
    relayBaseUrl: devRelayBaseUrlFromEnv(
      "dev",
      "TRAYCER_DEV_RELAY_BASE_URL",
      RELAY_BASE_URL,
      process.env,
    ),
    hostLabel: slot,
    // The checked-in scheme both native projects register; dev builds are
    // never re-stamped.
    returnScheme: "traycer",
    // Off unless a developer exports the DSN deliberately - the one way to
    // verify reporting end to end from the dev loop. Events then land tagged
    // `environment: "dev"`.
    sentryDsn: sentryDsnFromEnv(process.env),
    // The dev loop builds no release, so there is no release or build commit
    // to name.
    sentryRelease: "",
    buildCommit: "",
    devHost: {
      devHostPath: DEV_HOST_PATH,
      host: {
        hostId: host.hostId,
        label: slot,
        // `local`, not `remote`: this entry IS a 127.0.0.1 host the browser
        // dials directly on its own `websocketUrl`, which is what `local` means
        // (`host-client/host-directory.ts`). `remote` now denotes the relay
        // path - an authn-minted attach grant plus a Noise-NK handshake against
        // the host's registry-published public key - and never dials this URL,
        // so a local address behind `remote` has no transport to build.
        kind: "local",
        websocketUrl: host.websocketUrl,
        version: host.version,
        status: "available",
      },
    },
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
  const environment = resolveMobileEnvironment();
  const bundledDevelopment = resolveBundledDevelopment(
    environment,
    process.env[GUI_MODE_ENV],
  );
  const webOutDir = resolve(mobileRoot, "dist", "web");
  // Never under the bundled dev loop: it emits full sourcemaps for local
  // debugging, and an upload pass would delete them from under the developer.
  const sentryUpload = bundledDevelopment
    ? null
    : sentryUploadOptionsFromEnv(process.env, webOutDir);
  const config =
    environment === "dev"
      ? await guiAppDevConfig()
      : shippedConfig(environment, {
          sentryDsn: sentryDsnFromEnv(process.env),
          sentryRelease: sentryUpload?.release?.name ?? "",
          buildCommit: shippedBuildCommit(sentryUpload !== null),
        });

  // The dev server (and its pid.json endpoint) exist only for the loopback
  // scaffolding; a shipped build neither serves nor needs a port. The
  // physical-device lane (`dev:ios:device`) overrides the bind address so a
  // phone on the same LAN can load the bundle; everything else stays on
  // loopback.
  let server: UserConfig["server"];
  let preview: UserConfig["preview"];
  if (environment === "dev") {
    const portRaw = requiredEnv("PORT");
    const port = Number.parseInt(portRaw, 10);
    if (!Number.isInteger(port) || port < 1 || port > 65_535) {
      throw new Error("PORT must be a valid TCP port");
    }
    const hostRaw = process.env.TRAYCER_DEV_VITE_HOST;
    const host =
      typeof hostRaw === "string" && hostRaw.trim().length > 0
        ? hostRaw.trim()
        : "127.0.0.1";
    if (bundledDevelopment) {
      preview = { host, port, strictPort: true };
    } else {
      server = {
        host,
        port,
        strictPort: true,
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
  }

  return {
    root: resolve(mobileRoot, "src", "web"),
    define: {
      __TRAYCER_MOBILE_CONFIG__: JSON.stringify(config),
    },
    plugins: [
      ...(config.devHost === null
        ? []
        : [devHostEndpoint(config.devHost.host.label)]),
      ...(bundledDevelopment ? bundledBuildReload() : []),
      ...(process.env[DEV_ALLOW_LAN_BACKEND_ENV] === "1"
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
      tailwindcss(),
      pdfjsAssets(),
      sandboxAssets(),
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
      target: "es2022",
      emptyOutDir: true,
      outDir: webOutDir,
      // The tunnel-friendly development bundle favors rebuild speed and
      // debuggability (full sourcemaps, no minification). Ordinary builds keep
      // Vite's minification, and emit sourcemaps ONLY when an upload is
      // configured: `"hidden"` (no `sourceMappingURL` comment) so the WebView
      // never fetches them, and the upload plugin above removes the files
      // once Sentry has them. With no upload there is nothing to emit them
      // FOR - and every `.map` left in `dist/web` would ship in the app.
      minify: bundledDevelopment ? false : undefined,
      sourcemap: bundledDevelopment
        ? true
        : sentryUpload === null
          ? false
          : "hidden",
    },
    server,
    preview,
  };
});
