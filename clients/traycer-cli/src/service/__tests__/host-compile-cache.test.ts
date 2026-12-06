import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { HostInstallRecord } from "@traycer/protocol/config/installation-records";
import {
  compileCacheEnvKeys,
  prepareHostCompileCache,
} from "../host-compile-cache";

function record(installId: string | null, version: string): HostInstallRecord {
  return {
    installId,
    version,
    runtimeVersion: null,
    platform: "darwin",
    arch: "arm64",
    installedAt: "2026-05-15T00:00:00.000Z",
    source: { kind: "registry", value: version },
    archiveSha256: "a".repeat(64),
    signatureVerifiedAt: "2026-05-15T00:00:00.000Z",
    signatureKeyId: "test-key",
    sizeBytes: 1,
    executablePath: "/opt/traycer-host",
    executableSha256: null,
  };
}

describe("prepareHostCompileCache", () => {
  let work: string;
  let root: string;

  beforeEach(() => {
    work = mkdtempSync(join(tmpdir(), "traycer-compile-cache-"));
    root = join(work, "compile-cache");
  });
  afterEach(() => {
    rmSync(work, { recursive: true, force: true });
  });

  it("removes every other install's entry and keeps the current folder", async () => {
    mkdirSync(join(root, "old", "nested", "deeper"), { recursive: true });
    writeFileSync(join(root, "old", "nested", "deeper", "blob"), "x");
    mkdirSync(join(root, "current"), { recursive: true });
    writeFileSync(join(root, "current", "blob"), "keep");
    writeFileSync(join(root, "stray-file"), "x");

    const result = await prepareHostCompileCache(
      root,
      record("current", "1.0.0"),
    );

    expect(result).toBe(join(root, "current"));
    expect(existsSync(join(root, "old"))).toBe(false);
    expect(existsSync(join(root, "stray-file"))).toBe(false);
    expect(existsSync(join(root, "current", "blob"))).toBe(true);
  });

  it("names a legacy record without an install id by its version", async () => {
    mkdirSync(join(root, "other"), { recursive: true });

    const result = await prepareHostCompileCache(root, record(null, "1.2.3"));

    expect(result).toBe(join(root, "1.2.3"));
    expect(existsSync(join(root, "other"))).toBe(false);
  });

  it("replaces characters unsafe in a folder name", async () => {
    const result = await prepareHostCompileCache(
      root,
      record("a/b\\c:d e", "1.0.0"),
    );

    expect(result).toBe(join(root, "a_b_c_d_e"));
  });

  it("returns the folder without creating anything when the root is missing", async () => {
    const result = await prepareHostCompileCache(
      root,
      record("current", "1.0.0"),
    );

    expect(result).toBe(join(root, "current"));
    expect(existsSync(root)).toBe(false);
  });

  it("returns null when the root cannot be read", async () => {
    writeFileSync(root, "not a directory");

    const result = await prepareHostCompileCache(
      root,
      record("current", "1.0.0"),
    );

    expect(result).toBeNull();
  });
});

describe("compileCacheEnvKeys", () => {
  const env: NodeJS.ProcessEnv = {
    Node_Compile_Cache: "/a",
    NODE_COMPILE_CACHE: "/b",
    NODE_COMPILE_CACHE_PORTABLE: "1",
    PATH: "/bin",
  };

  it("finds every spelling on win32", () => {
    expect(compileCacheEnvKeys(env, "win32").sort()).toEqual([
      "NODE_COMPILE_CACHE",
      "Node_Compile_Cache",
    ]);
  });

  it("finds only the exact name on linux", () => {
    expect(compileCacheEnvKeys(env, "linux")).toEqual(["NODE_COMPILE_CACHE"]);
  });
});
