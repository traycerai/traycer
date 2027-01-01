import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

// The CLI setup gives each test file a private home. A plain repository-root
// run skips that setup, so this config refuses it before collection.
// Explicit package configs collect tests from their own directories.
export default defineConfig({
  plugins: [
    {
      name: "refuse-repository-root-run",
      config() {
        throw new Error(
          "Run Vitest from inside a package such as clients/traycer-cli. A plain run from the repository root could change files in your home folder.",
        );
      },
    },
  ],
  test: {
    sequence: { setupFiles: "list" },
    setupFiles: [
      resolve(import.meta.dirname, "scripts/test-worker-environment.ts"),
    ],
  },
});
