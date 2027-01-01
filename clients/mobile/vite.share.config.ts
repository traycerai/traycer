import { resolve } from "node:path";
import { defineConfig } from "vite";
import { asciiOnlyOutput } from "../gui-app/vite/ascii-only-output";
import platformFloor from "./platform-floor.json";
import { resolveMobileEnvironment } from "./scripts/mobile-environment";
import { shareConfig } from "./scripts/share-config";

/**
 * The iOS share extension's one script (`src/share/share-page.ts`), written
 * into the extension's own folder in the Xcode project. Not part of the page's
 * build: Android has no use for it, and the extension's web view runs it as
 * one file with no page to load more from.
 */
const protocolRoot = resolve(__dirname, "..", "..", "protocol");

export default defineConfig({
  publicDir: false,
  define: {
    __TRAYCER_SHARE_CONFIG__: JSON.stringify(
      shareConfig(
        resolveMobileEnvironment(process.env.TRAYCER_MOBILE_ENV),
        process.env,
      ),
    ),
    "process.env.NODE_ENV": JSON.stringify("production"),
  },
  plugins: [asciiOnlyOutput()],
  resolve: {
    alias: {
      "@traycer/protocol/utils": resolve(protocolRoot, "utils"),
      "@traycer/protocol": resolve(protocolRoot, "src"),
      "@traycer-clients/shared": resolve(__dirname, "..", "shared"),
    },
  },
  build: {
    target: `safari${platformFloor.ios}`,
    outDir: resolve(__dirname, "ios", "App", "ShareExtension", "Generated"),
    emptyOutDir: true,
    lib: {
      entry: resolve(__dirname, "src", "share", "share-page.ts"),
      formats: ["iife"],
      name: "traycerShareScript",
      fileName: () => "share.js",
    },
  },
});
