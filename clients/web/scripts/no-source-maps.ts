import { readdirSync } from "node:fs";
import type { Plugin } from "vite";

/**
 * Stops a build that leaves a `.map` file in its output. The upload deletes
 * the maps it sent but says nothing when a delete fails, and everything in
 * this output is published.
 */
export function noSourceMapsLeft(outDir: string): Plugin {
  return {
    name: "traycer-no-source-maps-left",
    // After the upload plugin's own `writeBundle`, which sends and deletes.
    writeBundle: {
      order: "post",
      sequential: true,
      handler: () => {
        const left = readdirSync(outDir, {
          recursive: true,
          encoding: "utf8",
        }).filter((file) => file.endsWith(".map"));
        if (left.length > 0) {
          throw new Error(
            `Source maps left in the published files: ${left.join(", ")}`,
          );
        }
      },
    },
  };
}
