import { expect, inject, it } from "vitest";
import { join } from "node:path";
import { mkdirSync } from "node:fs";
import { hostHomeDir } from "../../../../clients/traycer-cli/src/store/paths";

it("refuses an unconfigured host lookup", () => {
  expect(Object.hasOwn(globalThis, "__vitest_worker__")).toBe(true);
  const expected = join(inject("scratch"), "caller", ".traycer", "host");
  expect(() => {
    const host = hostHomeDir("production");
    if (host !== expected) throw new Error("unexpected host");
    mkdirSync(join(host, "marker"), { recursive: true });
  }).toThrow(/^Run the tests from inside the package\.$/);
});
