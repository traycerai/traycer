import { createRequire } from "node:module";
import { expect, it } from "vitest";

// An older nested Shiki made the worker scan every word mark for every
// token. Check the actual resolution from the worker after a fresh install.
it("resolves the diff worker's Shiki core to the one used by chat", () => {
  const worker = import.meta.resolve("@pierre/diffs/worker/worker.js");
  expect(createRequire(worker).resolve("shiki/core")).toBe(
    createRequire(import.meta.url).resolve("shiki/core"),
  );
});
