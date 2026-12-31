import type { Plugin } from "vite";
import type { MobileEnvironment } from "./mobile-environment";

// main.tsx narrows 'self' to the sandbox loader's path before the first render.
// Artifact documents have their own origins and policies on both platforms.
const framePolicy =
  "frame-src 'self' traycer-artifact: https://*.traycer-artifact.invalid";

// Live reload, React refresh and the LAN shim run inline in development.
const devPolicy = [framePolicy, "object-src 'none'", "base-uri 'self'"];

const shippedPolicy = [
  "default-src 'none'",
  // Android's fallback bridge is inserted immediately after <head>, before this meta takes effect.
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  // The lightbox fetches local image bytes. Host sockets can use loopback or LAN.
  "connect-src 'self' blob: data: https: wss: ws:",
  "media-src 'self' blob: https: traycer-artifact:",
  "worker-src 'self'",
  framePolicy,
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
];

export function pageCsp(environment: MobileEnvironment): Plugin {
  const directives = environment === "dev" ? devPolicy : shippedPolicy;
  return {
    name: "traycer-mobile-page-csp",
    transformIndexHtml() {
      return [
        {
          tag: "meta",
          attrs: {
            "http-equiv": "Content-Security-Policy",
            content: directives.join("; "),
          },
          injectTo: "head-prepend",
        },
      ];
    },
  };
}
