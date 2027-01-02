import { expect, it } from "vitest";
import { hostVersionInflatesFrames } from "../minimum-host-version";

it.each([
  ["1.2.0", true],
  ["2.4.1-staging.7", true],
  ["1.1.9", false],
  ["1.2.0-rc.1", false],
  ["0.0.0-dev", false],
  ["local-build-1", false],
  [null, false],
])("version %s reads a compressed frame: %s", (version, reads) => {
  expect(hostVersionInflatesFrames(version)).toBe(reads);
});
