import { resolve as resolveTestSetup } from "node:path";
import path from "path";
import { configDefaults, defineConfig } from "vitest/config";
import { ZOD_INLINE_SERVER_DEPS } from "./vitest.shared";
import { vitestRunTemp } from "../../scripts/vitest-run-temp";

const DOM_TEST_FILES = [
  "src/renderer-shell/__tests__/**/*.test.ts",
  "src/electron-preload/__tests__/**/*.test.ts",
  // Main-process suites that mount preload bridges, page-injected DOM
  // fixtures, or gui-app's browser-persisted Zustand stores in-process.
  "src/electron-main/browser-view/debug/__tests__/browser-closed-frames.test.ts",
  "src/electron-main/browser-view/debug/__tests__/desktop-zoomed-drag.test.ts",
  "src/electron-main/browser-view/debug/__tests__/embed-scroll.test.ts",
  "src/electron-main/desktop-state/__tests__/desktop-preference-import.test.ts",
  "src/electron-main/desktop-state/__tests__/desktop-preference-reset.test.ts",
  "src/electron-main/ipc/__tests__/window-page-start.test.ts",
  "src/electron-main/startup/__tests__/desktop-startup-unsynced-words.test.ts",
];
const projectExclude = [...configDefaults.exclude];

export default defineConfig({
  root: import.meta.dirname,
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
    globals: false,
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
      resolveTestSetup(import.meta.dirname, "../../scripts/bind-run-root.ts"),
      resolveTestSetup(
        import.meta.dirname,
        "../../scripts/test-poll-lasts-its-test.ts",
      ),
      "./vitest.setup.ts",
    ],
    // Only renderer-shell (which imports `encrypt-storage` and manipulates
    // `document`) and electron-preload (DOM press events) touch browser
    // globals; the ~410 main-process, IPC, and build-script suites run in
    // plain Node instead of booting a jsdom window per isolated worker.
    projects: [
      {
        extends: true,
        test: {
          name: "node",
          environment: "node",
          include: ["**/__tests__/**/*.test.ts"],
          exclude: [...projectExclude, ...DOM_TEST_FILES],
        },
      },
      {
        extends: true,
        test: {
          name: "dom",
          environment: "jsdom",
          include: DOM_TEST_FILES,
          exclude: projectExclude,
        },
      },
    ],
  },
});
