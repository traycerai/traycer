import path from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";
import { vitestRunTemp } from "../../scripts/vitest-run-temp";
import baseConfig, { compiledAsShipped } from "./vitest.config";

// The hidden-screens guard runs the app as shipped: the whole of `src` gets the
// production JSX step and then the React Compiler. Uncompiled, a hidden screen
// renders for reasons the app does not have. `vitest.config.ts` compiles only
// its listed files, and `vitest.react-compiler.config.ts` compiles after the
// development JSX step, where the compiler skips every component.
const APP_SOURCE =
  /[/\\]clients[/\\]gui-app[/\\]src[/\\](?!.*(?:__tests__|test-support)[/\\]).*\.tsx?$/;
const COMPILER_PROBE = /react-compiler-harness-probe\.tsx$/;

const base = baseConfig.test;

export default defineConfig({
  plugins: [
    vitestRunTemp(),
    ...compiledAsShipped([APP_SOURCE, COMPILER_PROBE]),
    react(),
  ],
  resolve: baseConfig.resolve,
  test: {
    ...base,
    include: ["src/__tests__/hidden-screens/*.compiled.tsx"],
    // The commit hook must be in place before React is first evaluated.
    setupFiles: [
      path.resolve(__dirname, "src/__tests__/hidden-screens/commit-census.ts"),
      ...[base?.setupFiles ?? []].flat(),
    ],
    testTimeout: 90_000,
  },
});
