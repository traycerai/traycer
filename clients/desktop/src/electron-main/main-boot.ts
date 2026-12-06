// Electron's entry (`dist/main/index.js`). It sets the app's identity, turns
// V8's compile cache on in that identity's data folder, and then loads the
// main bundle (`dist/main/main.js`), so a relaunch reads the bundle's compiled
// code from disk instead of compiling it on the main thread before the window
// can be created. It stays small: Electron compiles it from source on every
// launch.
import { createRequire, enableCompileCache } from "node:module";
import { mainCompileCacheRoot } from "./app/main-compile-cache";
import { applyDesktopRuntimeIdentity } from "./runtime-identity";

applyDesktopRuntimeIdentity();
enableCompileCache(mainCompileCacheRoot());
createRequire(__filename)("./main.js");
