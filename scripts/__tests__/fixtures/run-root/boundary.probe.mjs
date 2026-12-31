import { it, expect, inject, vi } from "vitest";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  mkdirSync,
  rmSync,
  lstatSync,
  symlinkSync,
  writeFileSync,
  readdirSync,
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
import {
  createdRootIdentity,
  removeEmptyCreatedRoot,
  ensurePrivateBootstrapDir,
  preparePrivateDataRoot,
} from "../../../../protocol/src/config/data-root-target";
import { acquireMigrationCoordinatorLock } from "../../../../protocol/src/config/data-migration-admission";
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
it.each([
  [
    "admission",
    () =>
      acquireMigrationCoordinatorLock({
        bootstrapDir: join(outside, "lock"),
        probe: { ownStartIdentity: async () => null },
      }),
  ],
  [
    "bootstrap creation",
    () =>
      ensurePrivateBootstrapDir({
        bootstrapDir: join(outside, "bootstrap"),
        platform,
      }),
  ],
  [
    "migration",
    () =>
      preparePrivateDataRoot({
        requested: join(outside, "dest"),
        platform,
        protectedRoots: [],
        commands: {
          probeVolume: async () => ({
            driveType: "Fixed",
            fileSystem: "NTFS",
            reparseInPath: false,
          }),
          applyPrivateAcl: async () => ({
            ownerSid: "owner",
            currentUserSid: "owner",
            protectedFromInheritance: true,
            rules: [{ sid: "owner", allow: true, inherited: false }],
            childProbes: [[]],
          }),
        },
      }),
  ],
])("refuses %s before creation", async (_kind, attempt) => {
  await expect(attempt()).rejects.toThrow(refusal);
  expect(readdirSync(outside)).toEqual([]);
});
it("refuses cleanup even with a matching directory identity outside the run", async () => {
  const dir = join(outside, "retained");
  mkdirSync(dir);
  const root = createdRootIdentity(dir, lstatSync(dir, { bigint: true }));
  try {
    await expect(removeEmptyCreatedRoot(root)).rejects.toThrow(refusal);
    expect(readdirSync(outside)).toEqual(["retained"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
it("keeps an inward alias and missing descendants usable", () => {
  const home = fixture();
  const alias = join(home, "alias");
  symlinkSync(fixture(), alias, "junction");
  const leaf = join(alias, "missing");
  expect(withDataRootPaths(leaf, traycerDataRoot)).toBe(leaf);
  const moved = fixture();
  relocate(home, moved);
  expect(resolveDataRoot(home, platform).root).toBe(moved);
});
