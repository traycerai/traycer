import { resolve as resolveTestSetup } from "node:path";
import { defineConfig } from "vitest/config";
import path from "node:path";
import { vitestRunTemp } from "../../scripts/vitest-run-temp";

// The build bakes `__TRAYCER_MOBILE_CONFIG__` via `vite.config.ts`'s
// `define`; tests never run through that config, so any module-scope read of
// the global would throw a ReferenceError at import time without an equivalent
// definition here. The values themselves are inert — nothing in a jsdom test
// dials these endpoints.
const bakedConfig = {
  environment: "dev",
  authnBaseUrl: "http://127.0.0.1:1",
  serverBaseUrl: "http://127.0.0.1:1",
  iapAudience: "",
  signInUrl: "http://127.0.0.1:1/sign-in",
  relayBaseUrl: "ws://127.0.0.1:1",
  poolBaseUrl: "",
  webAppBaseUrl: null,
  hostLabel: "Traycer Mobile (vitest)",
  returnScheme: "traycer-dev",
  sentryDsn: "",
  sentryRelease: "",
  buildCommit: "",
  devHost: null,
} satisfies TraycerMobileBakedConfig;

export default defineConfig({
  root: import.meta.dirname,
  plugins: [vitestRunTemp()],
  define: {
    __TRAYCER_MOBILE_CONFIG__: JSON.stringify(bakedConfig),
  },
  resolve: {
    // The `@traycer/protocol` pair mirrors `clients/shared/vitest.config.ts`:
    // the workspace package resolves through the compiler's paths for `tsc`,
    // but vitest's vite resolver needs the same mapping stated here or a test
    // whose module graph reaches the protocol fails to resolve it on a fresh
    // checkout.
    alias: [
      {
        find: "@traycer-clients/shared",
        replacement: path.resolve(__dirname, "../shared"),
      },
      {
        find: "@traycer-clients/gui-app",
        replacement: path.resolve(__dirname, "../gui-app"),
      },
      {
        find: "@traycer-clients/mobile",
        replacement: path.resolve(__dirname, "./src"),
      },
      { find: "@", replacement: path.resolve(__dirname, "../gui-app/src") },
      {
        find: /^@traycer\/protocol\/utils\/(.*)$/,
        replacement: path.resolve(__dirname, "../../protocol/utils/$1"),
      },
      {
        find: /^@traycer\/protocol\/(.*)$/,
        replacement: path.resolve(__dirname, "../../protocol/src/$1"),
      },
      {
        find: /^@traycer\/html-source$/,
        replacement: path.resolve(
          __dirname,
          "../../packages/html-source/src/index.ts",
        ),
      },
    ],
  },
  test: {
    sequence: { setupFiles: "list" },
    setupFiles: [
      resolveTestSetup(
        import.meta.dirname,
        "../../scripts/test-worker-environment.ts",
      ),
      resolveTestSetup(import.meta.dirname, "./__tests__/test-browser-apis.ts"),
    ],
    // Vitest 5 flipped clearMocks to true; keep the v4 behavior (mock call history persists across tests).
    clearMocks: false,
    environment: "jsdom",
    include: [
      "src/**/*.test.ts",
      "src/**/*.test.tsx",
      "__tests__/**/*.test.ts",
      "__tests__/**/*.test.tsx",
    ],
    globals: false,
    // Some suites run real git commands and page builds. A CI machine can hold
    // one of these for over 15 s, although it takes under 2 s alone.
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
});
