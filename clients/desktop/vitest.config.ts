import { resolve as resolveTestSetup } from "node:path";
import path from "path";
import { defineConfig } from "vitest/config";
import { ZOD_INLINE_SERVER_DEPS } from "./vitest.shared";
import { vitestRunTemp } from "../../scripts/vitest-run-temp";

export default defineConfig({
  plugins: [vitestRunTemp()],
  resolve: {
    alias: [
      // gui-app stores, loaded by the desktop preference tests. A string
      // alias of "@" would also claim @traycer packages.
      {
        find: /^@\/(.*)$/,
        replacement: path.resolve(__dirname, "../gui-app/src/$1"),
      },
      {
        find: /^@traycer\/html-source$/,
        replacement: path.resolve(
          __dirname,
          "../../packages/html-source/src/index.ts",
        ),
      },
      {
        find: "@traycer-clients/gui-app",
        replacement: path.resolve(__dirname, "../gui-app"),
      },
      {
        find: "@traycer-clients/shared",
        replacement: path.resolve(__dirname, "../shared"),
      },
      {
        find: "@traycer-clients/desktop",
        replacement: path.resolve(__dirname, "./src"),
      },
      // Match gui-app: resolve the protocol source directly (vitest doesn't use
      // tsconfig paths). `utils/*` lives outside `src/`, so it must come first.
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
    server: ZOD_INLINE_SERVER_DEPS,
    include: ["**/__tests__/**/*.test.ts"],
    globals: false,
    // jsdom provides `self` / `window` / `localStorage` so the renderer-shell
    // tests can `import "encrypt-storage"` (UMD wrapper references `self`).
    environment: "jsdom",
    // Home sandbox: re-points `os.homedir()` at the (per-test) env and
    // baselines HOME to a temp dir, so no suite - nor electron-log's file
    // transport - can write into the real `~` on any runtime. Deliberately
    // NOT wired into vitest.config.packaging.ts: the real electron-builder
    // pack there needs the real `~/Library/Caches/electron-builder`.
    setupFiles: [
      resolveTestSetup(
        import.meta.dirname,
        "../../scripts/test-worker-environment.ts",
      ),
      resolveTestSetup(
        import.meta.dirname,
        "../../scripts/test-poll-lasts-its-test.ts",
      ),
      "./vitest.setup.ts",
    ],
  },
});
