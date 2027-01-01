import { createHash } from "node:crypto";
import type { ShippedEnvironment } from "../../gui-app/vite/shipped-backends";

type HeaderSet = Readonly<Record<string, string>>;

/**
 * The headers every answer from the web app's address carries: those of its
 * entry in `paths`, else `default`. A set replaces the other, never adds to it.
 */
export interface PageHeaders {
  readonly paths: readonly {
    readonly path: string;
    readonly headers: HeaderSet;
  }[];
  /**
   * The app page on every address, and every file. A worker follows the policy
   * on its own file's answer, not the page's.
   */
  readonly default: HeaderSet;
}

/** The page Vite's own server answers: React's refresh code runs inline in it. */
export const DEV_SCRIPT_NONCE = "traycer-dev";

const SANDBOX_LOADER_PATH = "/sandbox/index.html";

const LOOPBACK_SOURCES = [
  "http://localhost:*",
  "http://127.0.0.1:*",
  "ws://localhost:*",
  "ws://127.0.0.1:*",
];

/**
 * The folder pages' site as one exact frame source. Anything wider, or a value
 * that could end the directive, stops the build.
 */
function artifactPagesSource(pattern: string, dev: boolean): string {
  const allowed =
    /^https:\/\/\*(?:\.[a-z0-9-]+){2,}$/.test(pattern) ||
    (dev && /^http:\/\/\*\.localhost:\d+$/.test(pattern));
  if (!allowed) {
    throw new Error(
      `artifactPages must be https://*.<domain>, or http://*.localhost:<port> in dev (got "${pattern}")`,
    );
  }
  return pattern;
}

export function pageHeaders(input: {
  /** `dev` for a page that Vite's own server or a dev build serves. */
  readonly environment: "dev" | ShippedEnvironment;
  /** The page's own origin. */
  readonly origin: string;
  readonly artifactPages: string | null;
  /** The text of the page's import map, or `null` for a page without one. */
  readonly importMap: string | null;
}): PageHeaders {
  const dev = input.environment === "dev";
  // A local address is plain http, and stays so.
  const httpsOnly: HeaderSet = input.origin.startsWith("https://")
    ? { "Strict-Transport-Security": "max-age=31536000" }
    : {};
  const appPolicy = [
    "default-src 'none'",
    // Wasm: the diff highlighter's worker and the PDF viewer's picture codecs.
    // No inline script, so nothing an agent writes into the page can run. The
    // import map is no script, but a browser asks for its hash like one.
    [
      "script-src 'self' 'wasm-unsafe-eval'",
      ...(input.importMap === null
        ? []
        : [
            `'sha256-${createHash("sha256").update(input.importMap).digest("base64")}'`,
          ]),
      ...(dev ? [`'nonce-${DEV_SCRIPT_NONCE}'`] : []),
    ].join(" "),
    // mermaid, Tiptap, sonner, xterm, CodeMirror and docx-preview add `<style>`
    // tags while they run.
    "style-src 'self' 'unsafe-inline'",
    // An agent's picture in a chat can be at any `https` address.
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    // Our servers, the relay and the pool. The SVG viewer and the picture copy
    // action fetch an agent's address, so any host. A computer is reached
    // through the relay alone, so no plain `ws:`.
    [
      "connect-src 'self' blob: data: https: wss:",
      ...(dev ? LOOPBACK_SOURCES : []),
    ].join(" "),
    // Published video and audio play from a cloud address.
    "media-src 'self' blob: https:",
    "worker-src 'self'",
    // By its full path, so a sandboxed page cannot take its own frame to
    // another address of the app.
    [
      `frame-src ${input.origin}${SANDBOX_LOADER_PATH}`,
      ...(input.artifactPages === null
        ? []
        : [artifactPagesSource(input.artifactPages, dev)]),
    ].join(" "),
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");

  return {
    paths: [
      {
        path: SANDBOX_LOADER_PATH,
        headers: {
          // It writes whatever HTML its opener hands it, so it never runs as
          // this origin, even opened directly or framed without `sandbox`.
          // Without the app policy, which would refuse its own inline script.
          "Content-Security-Policy":
            "sandbox allow-scripts allow-forms; frame-ancestors 'self'",
          "X-Content-Type-Options": "nosniff",
          ...httpsOnly,
        },
      },
    ],
    default: {
      "Content-Security-Policy": appPolicy,
      // Voice input: this page may ask for the microphone, no page inside it.
      "Permissions-Policy": "microphone=(self)",
      "X-Content-Type-Options": "nosniff",
      ...httpsOnly,
    },
  };
}
