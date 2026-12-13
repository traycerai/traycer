import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: [
      {
        find: "@traycer-clients/shared",
        replacement: resolve(import.meta.dirname, "../shared"),
      },
      {
        find: "@traycer/protocol/utils",
        replacement: resolve(import.meta.dirname, "../../protocol/utils"),
      },
      {
        find: "@traycer/protocol",
        replacement: resolve(import.meta.dirname, "../../protocol/src"),
      },
    ],
  },
  test: { environment: "node", include: ["**/__tests__/**/*.test.ts"] },
});
