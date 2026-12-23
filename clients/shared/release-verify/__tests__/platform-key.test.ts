import { describe, expect, it } from "vitest";
import { hostPlatformKeyFor } from "../platform-key";

describe("hostPlatformKeyFor", () => {
  it.each([
    ["win32", "arm64", "win32-x64"],
    ["win32", "x64", "win32-x64"],
    ["darwin", "arm64", "darwin-arm64"],
    ["linux", "arm64", "linux-arm64"],
    ["linux", "x64", "linux-x64"],
    ["win32", "ia32", null],
    ["freebsd", "x64", null],
  ])("%s/%s -> %s", (platform, arch, expected) => {
    expect(hostPlatformKeyFor(platform, arch)).toBe(expected);
  });
});
