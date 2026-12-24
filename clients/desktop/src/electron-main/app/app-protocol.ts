import { loggableError } from "@traycer-clients/shared/platform/desktop-state-fault";
import { protocol, net } from "electron";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import {
  extname,
  isAbsolute,
  join,
  normalize,
  relative,
  resolve,
} from "node:path";
import { config, isDevBuild } from "../../config";
import { log } from "./logger";
import { SANDBOX_SCHEME_PRIVILEGES } from "./sandbox-protocol";

export const APP_SCHEME = "app";
const APP_HOST = "renderer";

/**
 * The renderer's own code and markup, answered from one whole-file read.
 * Its first paint waits on several hundred of these, and a `net.fetch`
 * body streamed back through `protocol.handle` costs this main thread a
 * task per chunk, so serving them that way queued the paint behind the
 * main thread. Everything else (media, fonts, images, source maps) still
 * goes through `net.fetch`, which keeps its range and type handling.
 */
const WHOLE_FILE_TYPES: Readonly<Record<string, string>> = {
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
};

/**
 * Pre-`whenReady` registration of the `app://` scheme as privileged. Must
 * be called before `app.whenReady()` or Chromium initializes without the
 * scheme and `protocol.handle` becomes a no-op.
 *
 * `standard: true` is required for relative path resolution to work like
 * `https://` does. `secure: true` exempts the scheme from mixed-content
 * blocking. `supportFetchAPI` and `corsEnabled` keep fetch/import paths
 * inside the renderer working. `stream: true` enables ReadableStream
 * responses (required for large assets to stream).
 *
 * Production and staging builds opt into `codeCache` to speed up renderer
 * launch. This deliberately accepts the trade-off of storing compiled scripts
 * in the user-writable profile: Blink's source hash and V8's compatibility
 * checks do not authenticate the compiled bytecode, so another program running
 * as the same user could supply code that the signed app then runs. Dev builds
 * stay uncached.
 *
 * The sandbox scheme rides the same call because Electron keeps only the
 * last raw registration (see `runPreReady`).
 */
export function registerAppScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: APP_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true,
        bypassCSP: false,
        ...(config.environment === "staging" ||
        config.environment === "production"
          ? { codeCache: true }
          : {}),
      },
    },
    SANDBOX_SCHEME_PRIVILEGES,
  ]);
}

/**
 * Resolves the on-disk root that `app://renderer/...` serves out of.
 *
 *   - Shipped (staging/production): `<process.resourcesPath>/renderer`,
 *     populated by electron-builder's `extraResources` mapping.
 *   - Dev slot: the bundle runs from `dist/main`, so the renderer build
 *     sits at `../renderer` relative to it.
 */
function resolveRendererRoot(): string {
  return isDevBuild
    ? join(__dirname, "..", "renderer")
    : join(process.resourcesPath, "renderer");
}

/**
 * Post-`whenReady` registration of the `app://` handler. Serves files
 * under the renderer dist root. Path-traversal defense: every requested
 * path is resolved and rejected if it escapes the renderer root.
 */
export function installAppProtocolHandler(): void {
  const rendererRoot = resolveRendererRoot();
  protocol.handle(APP_SCHEME, async (request) => {
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return new Response("bad request", { status: 400 });
    }
    if (url.host !== APP_HOST) {
      log.warn("[app-protocol] unknown host");
      return new Response("not found", { status: 404 });
    }
    const requestedPath = decodeURIComponent(url.pathname);
    const normalized = normalize(requestedPath).replace(/^[\\/]+/, "");
    const resolved = resolve(rendererRoot, normalized);
    // Path-traversal defense: use `path.relative` rather than a string
    // `startsWith` check so we correctly reject sibling-directory escapes
    // (e.g. `rendererRoot = /var/foo`, `resolved = /var/foobar/...`)
    // which prefix-match the renderer root string without being inside it.
    const rel = relative(rendererRoot, resolved);
    if (rel.startsWith("..") || isAbsolute(rel)) {
      log.warn("[app-protocol] path traversal blocked");
      return new Response("forbidden", { status: 403 });
    }
    // Do not serve index.html for arbitrary paths. Desktop app routes travel
    // through the preload, which asks main; app:// remains a strict file server so
    // missing assets fail as real 404s instead of returning the SPA shell.
    const finalPath =
      normalized === "" || normalized === "/"
        ? resolve(rendererRoot, "index.html")
        : resolved;
    const wholeFileType = WHOLE_FILE_TYPES[extname(finalPath)];
    if (wholeFileType !== undefined) {
      try {
        const body = await readFile(finalPath);
        return new Response(body, {
          headers: { "content-type": wholeFileType },
        });
      } catch (err) {
        log.warn("[app-protocol] read failed", { error: loggableError(err) });
        return new Response("not found", { status: 404 });
      }
    }
    try {
      return await net.fetch(pathToFileURL(finalPath).toString());
    } catch (err) {
      log.warn("[app-protocol] fetch failed", { error: loggableError(err) });
      return new Response("not found", { status: 404 });
    }
  });
  log.debug("[app-protocol] handler installed");
}

export function buildAppUrl(): string {
  return `app://${APP_HOST}/`;
}
