import { resolve as resolveTestSetup } from "node:path";
import { defineConfig } from "vitest/config";
import { ZOD_INLINE_SERVER_DEPS } from "./vitest.shared";
import { vitestRunTemp } from "../../scripts/vitest-run-temp";

// Dedicated config for the real `electron-builder` packaging test - kept
// entirely separate from `vitest.config.ts` (the default `bun run test`
// suite) because that test stamps the real, shared `src/config.ts` to
// `"production"` for the duration of a real pack. See the long comment in
// `scripts/prepack/__integration_tests__/electron-builder-packaging.test.ts`
// for why running it inside the default suite's concurrent worker pool
// raced with unrelated tests that import `../config`. Run via
// `bun run test:packaging`.
export default defineConfig({
  root: import.meta.dirname,
  plugins: [vitestRunTemp()],
  test: {
    sequence: { setupFiles: "list" },
    setupFiles: [
      resolveTestSetup(
        import.meta.dirname,
        "../../scripts/test-worker-environment.ts",
      ),
      resolveTestSetup(import.meta.dirname, "../../scripts/bind-run-root.ts"),
    ],
    // Vitest 5 flipped clearMocks to true; keep the v4 behavior (mock call history persists across tests).
    clearMocks: false,
    server: ZOD_INLINE_SERVER_DEPS,
    include: ["scripts/prepack/__integration_tests__/**/*.test.ts"],
    globals: false,
    fileParallelism: false,
  },
});
