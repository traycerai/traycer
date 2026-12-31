import { resolve as resolveTestSetup } from "node:path";
import { defineConfig } from "vitest/config";
import { vitestRunTemp } from "./vitest-run-temp";

export default defineConfig({
  root: import.meta.dirname,
  plugins: [vitestRunTemp()],
  test: {
    sequence: { setupFiles: "list" },
    setupFiles: [
      resolveTestSetup(import.meta.dirname, "test-worker-environment.ts"),
    ],
    // Vitest 5 flipped clearMocks to true; keep the v4 behavior (mock call history persists across tests).
    clearMocks: false,
    include: ["__tests__/**/*.test.{ts,mjs,js}"],
    environment: "node",
  },
});
