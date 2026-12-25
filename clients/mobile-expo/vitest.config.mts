import { resolve } from "node:path";
import { defineConfig, type Plugin } from "vitest/config";
import { files, packages } from "./src/native/module-map.cjs";

const replacements = new Map<string, string>(Object.entries(files));

/** Swaps the same shared modules Metro swaps. */
const moduleMap: Plugin = {
  name: "module-map",
  enforce: "pre",
  async resolveId(id, importer) {
    const found = await this.resolve(id, importer, { skipSelf: true });
    return found === null ? null : (replacements.get(found.id) ?? found);
  },
};

export default defineConfig({
  plugins: [moduleMap],
  resolve: {
    alias: [
      // Whole names only, as in Metro: a path inside a package is not swapped.
      ...Object.entries({
        ...packages,
        "idb-keyval": resolve(
          import.meta.dirname,
          "src/native/__tests__/idb-keyval.ts",
        ),
      }).map(([name, replacement]) => ({
        find: new RegExp(`^${name}$`),
        replacement,
      })),
      ...[
        "@tanstack/react-query",
        "@tiptap/y-tiptap",
        "date-fns",
        "sonner",
        "y-protocols",
        "yjs",
        "zod",
        "zustand",
      ].map((name) => ({
        find: name,
        replacement: resolve(
          import.meta.dirname,
          "../gui-app/node_modules",
          name,
        ),
      })),
      {
        find: "@",
        replacement: resolve(import.meta.dirname, "../gui-app/src"),
      },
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
