import { resolve } from "node:path";
import { expect, it } from "vitest";
import { createVitest } from "vitest/node";

const repoRoot = resolve(import.meta.dirname, "../..");

it("refuses a run started from the repository root, where no package's setup would load", async () => {
  await expect(
    createVitest("test", { root: repoRoot, watch: false }),
  ).rejects.toThrow("Run Vitest from inside a package");
});

it("collects only protocol tests when its config is selected from another package", async () => {
  const runner = await createVitest("test", {
    config: resolve(repoRoot, "protocol/vitest.config.ts"),
    watch: false,
  });
  try {
    const specs = await runner.globTestSpecifications([
      "vitest-root-run-refused.test.ts",
      "linux-install-ending-run.test.ts",
      "src/config/__tests__/store.test.ts",
    ]);
    expect(specs.map((spec) => resolve(spec.moduleId))).toEqual([
      resolve(repoRoot, "protocol/src/config/__tests__/store.test.ts"),
    ]);
  } finally {
    await runner.close();
  }
});
