import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, inject, it, vi } from "vitest";
import { traycerDataRoot } from "../../../../protocol/src/config/data-root";

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, homedir: actual.tmpdir };
});

it("leaves the resolver bound to the previous mock", () => {
  const { caller, shared } = inject("roots");
  expect(tmpdir()).toBe(shared);
  expect(traycerDataRoot()).toBe(join(shared, ".traycer"));
  for (const root of [caller, shared]) {
    const host = join(root, ".traycer", "host");
    mkdirSync(host, { recursive: true });
    writeFileSync(join(host, "sentinel"), String(process.pid), { flag: "wx" });
  }
});
