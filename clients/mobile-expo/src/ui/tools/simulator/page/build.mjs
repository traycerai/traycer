// Run after a change in this folder: bun src/ui/tools/simulator/page/build.mjs
import { bundlePage } from "../../page/bundle.mjs";

await bundlePage({
  here: import.meta.dir,
  /** What the app answers itself, by the file that replaces it here. */
  replaced: { app: ["hooks/host/use-retry-on-host-update"] },
});
