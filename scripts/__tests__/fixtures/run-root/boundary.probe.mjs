import { it, expect, inject, vi } from "vitest";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  realpathSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  mkdtempSync,
} from "node:fs";
import {
  dataBootstrapDir,
  defaultDataRoot,
  resolveDataRoot,
  traycerDataRoot,
  withDataRootPaths,
} from "../../../../protocol/src/config/data-root";
import { captureStartupGateEvidence } from "../../../../protocol/src/config/data-bootstrap-records";
const state = vi.hoisted(() => ({ home: "" }));
vi.mock("node:os", async (load) => ({
  ...(await load()),
  homedir: () => state.home,
}));
const refusal = /^Run the tests from inside the package\.$/;
const outside = join(inject("scratch"), "caller");
const platform = process.platform === "win32" ? "win32" : "posix";
function fixture() {
  const home = mkdtempSync(join(tmpdir(), "case-"));
  state.home = home;
  return home;
}
function relocate(home, root) {
  mkdirSync(join(home, ".traycer-bootstrap"));
  writeFileSync(
    join(home, ".traycer-bootstrap/location.json"),
    JSON.stringify({ version: 1, generation: 1, migrationId: null, root }),
  );
}
it.each([
  ["explicit", () => resolveDataRoot(outside, platform)],
  ["bootstrap", () => dataBootstrapDir(outside)],
  ["default", () => defaultDataRoot(outside)],
  ["scope", () => withDataRootPaths(outside, traycerDataRoot)],
  [
    "sibling prefix",
    () => {
      const sibling = tmpdir() + "-sibling";
      mkdirSync(sibling);
      try {
        return withDataRootPaths(sibling, traycerDataRoot);
      } finally {
        rmSync(sibling, { recursive: true });
      }
    },
  ],
  [
    "joined evidence",
    () =>
      captureStartupGateEvidence({
        homeDir: outside,
        platform,
        processResolution: null,
      }),
  ],
  [
    "supplied evidence",
    () =>
      captureStartupGateEvidence({
        homeDir: fixture(),
        platform,
        processResolution: { bootstrapDir: outside },
      }),
  ],
  [
    "relocated",
    () => {
      relocate(fixture(), outside);
      return traycerDataRoot();
    },
  ],
  [
    "outward",
    () => {
      const dir = join(fixture(), "alias");
      symlinkSync(outside, dir, "junction");
      return withDataRootPaths(join(dir, "missing"), traycerDataRoot);
    },
  ],
  [
    "dangling",
    () => {
      const home = fixture();
      symlinkSync(join(home, "missing"), join(home, ".traycer"), "junction");
      return traycerDataRoot();
    },
  ],
])("rejects %s", (_kind, read) => {
  expect(read).toThrow(refusal);
});
it("checks a warm destination without changing home", () => {
  const home = fixture();
  const dir = join(home, "selected");
  mkdirSync(dir);
  relocate(home, dir);
  expect(traycerDataRoot()).toBe(dir);
  rmSync(dir, { recursive: true });
  symlinkSync(outside, dir, "junction");
  expect(traycerDataRoot).toThrow(refusal);
});
it("checks the actual home again after restoring the caller", () => {
  const home = fixture();
  expect(traycerDataRoot()).toBe(join(home, ".traycer"));
  state.home = outside;
  expect(traycerDataRoot).toThrow(refusal);
});
it.each(["/", "///", "/missing", "//missing"])(
  "refuses a dangling scoped link followed by %s",
  (suffix) => {
    const home = fixture();
    const alias = join(home, "alias");
    symlinkSync(join(home, "missing"), alias, "junction");
    expect(() => withDataRootPaths(alias + suffix, traycerDataRoot)).toThrow(
      refusal,
    );
  },
);
it("keeps an inward alias and missing descendants usable", () => {
  const home = fixture();
  const alias = join(home, "alias");
  symlinkSync(fixture(), alias, "junction");
  expect(withDataRootPaths(alias + "/", traycerDataRoot)).toBe(alias + "/");
  const leaf = join(alias, "missing");
  expect(withDataRootPaths(leaf, traycerDataRoot)).toBe(leaf);
  const moved = fixture();
  relocate(home, moved);
  expect(resolveDataRoot(home, platform).root).toBe(moved);
});

it("keeps the native probe across module resets without consuming a suite's spy", async () => {
  const home = fixture();
  vi.resetModules();
  const spy = vi.spyOn(realpathSync, "native");
  try {
    const { defaultDataRoot: freshRoot } =
      await import("../../../../protocol/src/config/data-root");
    spy.mockClear();
    expect(freshRoot(home)).toBe(join(home, ".traycer"));
    expect(spy).not.toHaveBeenCalled();
  } finally {
    spy.mockRestore();
  }
});

it("accepts an absolute foreign profile but refuses relative and parent components", () => {
  const profile =
    platform === "win32" ? "/profiles/example" : "D:\\profiles\\example";
  expect(withDataRootPaths(profile, traycerDataRoot)).toBe(profile);
  for (const path of ["D:relative", profile + "/../other"]) {
    expect(() => withDataRootPaths(path, traycerDataRoot)).toThrow(refusal);
  }
});
