import { readFileSync } from "node:fs";
import type { Plugin } from "vite";

export function unicodeLicense(): Plugin {
  return {
    name: "traycer-unicode-license",
    apply: "build",
    generateBundle() {
      // Vite strips the notice from the minified collation table.
      this.emitFile({
        type: "asset",
        fileName: "UNICODE-LICENSE.txt",
        source: readFileSync(
          new URL(
            "../../../protocol/src/common/search-fold-data.LICENSE",
            import.meta.url,
          ),
        ),
      });
    },
  };
}
