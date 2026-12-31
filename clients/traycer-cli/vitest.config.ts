import { resolve as resolveTestSetup } from "node:path";
import { defineConfig } from "vitest/config";
import path from "node:path";
import { memoryTempRoot, vitestRunTemp } from "../../scripts/vitest-run-temp";

// Standalone vitest config for the CLI workspace. Tests live under
// `src/**/__tests__/`. vitest does not read tsconfig paths, so the workspace
// imports (`@traycer-clients/shared`, `@traycer/protocol/*`) are resolved here,
// mirroring the desktop/gui-app configs. `utils/*` lives outside protocol's
// `src/`, so its alias must come before the general protocol alias.
export default defineConfig({
  root: import.meta.dirname,
  plugins: [vitestRunTemp(memoryTempRoot())],
  resolve: {
    alias: [
      { find: "@traycer/cli", replacement: path.resolve(__dirname, "./src") },
      {
        find: "@traycer-clients/shared",
        replacement: path.resolve(__dirname, "..", "shared"),
      },
      {
        find: /^@traycer\/protocol\/utils\/(.*)$/,
        replacement: path.resolve(
          __dirname,
          "..",
          "..",
          "protocol",
          "utils",
          "$1",
        ),
      },
      {
        find: /^@traycer\/protocol\/(.*)$/,
        replacement: path.resolve(
          __dirname,
          "..",
          "..",
          "protocol",
          "src",
          "$1",
        ),
      },
    ],
  },
  test: {
    sequence: { setupFiles: "list" },
    // Vitest 5 flipped clearMocks to true; keep the v4 behavior (mock call history persists across tests).
    clearMocks: false,
    // Anchored to the package directory so siblings whose names merely
    // CONTAIN "zod" (`zod-to-json-schema`, `@hookform/resolvers/zod`) are
    // not dragged in. Full rationale for the workaround itself lives in
    // `clients/desktop/vitest.shared.ts`.
    server: { deps: { inline: [/[\\/]node_modules[\\/]zod[\\/]/] } },
    include: ["src/**/__tests__/**/*.test.ts"],
    // Refuses any `fetch` that leaves loopback - see the file for why.
    setupFiles: [
      resolveTestSetup(
        import.meta.dirname,
        "../../scripts/test-worker-environment.ts",
      ),
      resolveTestSetup(import.meta.dirname, "../../scripts/bind-run-root.ts"),
      resolveTestSetup(
        import.meta.dirname,
        "../../scripts/test-poll-lasts-its-test.ts",
      ),
      "./vitest.setup.ts",
    ],
    globals: false,
  },
});
