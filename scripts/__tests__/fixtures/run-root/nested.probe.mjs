import { tmpdir } from "node:os";
import { expect, inject, it, vi } from "vitest";
import { join } from "node:path";
import { mkdirSync } from "node:fs";
import { hostHomeDir } from "../../../../clients/traycer-cli/src/store/paths";
import { withDataRootPaths } from "../../../../protocol/src/config/data-root";

vi.mock("node:os", async (load) => ({
  ...(await load()),
  homedir: () => join(tmpdir(), "nested"),
}));

it("collects and enforces containment in the worker", () => {
  expect(Object.hasOwn(globalThis, "__vitest_worker__")).toBe(true);
  const home = join(tmpdir(), "nested");
  mkdirSync(home);
  expect(hostHomeDir("production")).toBe(join(home, ".traycer", "host"));
  expect(() =>
    withDataRootPaths(join(inject("scratch"), "caller"), () =>
      hostHomeDir("production"),
    ),
  ).toThrow(/^Run the tests from inside the package\.$/);
});
