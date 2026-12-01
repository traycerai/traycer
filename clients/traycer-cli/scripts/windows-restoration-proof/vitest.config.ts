import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

const kitRoot = import.meta.dirname;

export default defineConfig({
  root: kitRoot,
  resolve: {
    alias: [
      {
        find: /^@traycer\/protocol\/(.*)$/,
        replacement: resolve(kitRoot, "../../../../protocol/src/$1"),
      },
    ],
  },
  test: {
    sequence: { setupFiles: "list" },
    setupFiles: [
      resolve(
        import.meta.dirname,
        "../../../../scripts/test-worker-environment.ts",
      ),
    ],
    environment: "node",
    include: ["__tests__/windows-proof-timeout.test.ts"],
  },
});
