import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

// Each package's own config loads the setup that keeps its tests off this
// computer's real home folder. A run from here would load none of them, and
// tests delete host identity files under whatever home they find.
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
