import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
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
      // The build copies the bundled code font's files without their licence,
      // which the Open Font License requires beside them.
      this.emitFile({
        type: "asset",
        fileName: "GEIST-MONO-LICENSE.txt",
        source: readFileSync(
          createRequire(import.meta.url).resolve(
            "@fontsource-variable/geist-mono/LICENSE",
          ),
        ),
      });
    },
  };
}
