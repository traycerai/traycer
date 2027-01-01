import "../../../../clients/traycer-cli/src/host/__tests__/start-teardown-evidence.test";
import { readFileSync } from "node:fs";
import { homedir } from "node:os"; // home-use homedir read current teardown case
import { join } from "node:path";
import { afterAll, afterEach, expect, inject } from "vitest";
import { traycerDataRoot } from "../../../../protocol/src/config/data-root";

const seen = new Set();
afterEach(() => {
  const { caller, shared } = inject("roots");
  for (const root of [caller, shared]) {
    expect(
      readFileSync(join(root, ".traycer", "host", "sentinel"), "utf8"),
    ).toBe(String(process.pid));
  }
  const home = homedir(); // home-use homedir read current teardown case
  expect(traycerDataRoot()).toBe(join(home, ".traycer"));
  expect(seen.has(home)).toBe(false);
  seen.add(home);
});

afterAll(() => {
  expect(seen.size).toBeGreaterThanOrEqual(2);
});
