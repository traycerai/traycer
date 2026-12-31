import { resolve } from "node:path";
import { vitestRunTemp } from "../../../vitest-run-temp.ts";
export default {
  plugins: [vitestRunTemp()],
  test: {
    sequence: { setupFiles: "list" },
    setupFiles: [
      resolve(import.meta.dirname, "../../../test-worker-environment.ts"),
      resolve(import.meta.dirname, "../../../bind-run-root.ts"),
    ],
  },
};
