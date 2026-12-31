import { resolve } from "node:path";
import { expect, it } from "vitest";
import { createVitest } from "vitest/node";

const repoRoot = resolve(import.meta.dirname, "../..");

it("refuses a run started from the repository root, where no package's setup would load", async () => {
  await expect(
    createVitest("test", { root: repoRoot, watch: false }),
  ).rejects.toThrow("Run Vitest from inside a package");
});
