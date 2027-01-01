import { describe, expect, it } from "vitest";
import { checkExecSyncStdio } from "./exec-sync-stdio-checker";

describe("checkExecSyncStdio flags every stderr-forwarding shape it currently misses", () => {
  it('flags stdio: "inherit"', () => {
    const result = checkExecSyncStdio(
      "fixture.ts",
      'import { execFileSync } from "node:child_process";\n' +
        'execFileSync("git", ["status"], { stdio: "inherit" });\n',
    );
    expect(result.totalCallSites).toBe(1);
    expect(result.violations).toHaveLength(1);
  });

  it("flags stdio: undefined", () => {
    const result = checkExecSyncStdio(
      "fixture.ts",
      'import { execFileSync } from "node:child_process";\n' +
        'execFileSync("git", ["status"], { stdio: undefined });\n',
    );
    expect(result.totalCallSites).toBe(1);
    expect(result.violations).toHaveLength(1);
  });

  it('flags an stdio array whose stderr slot (index 2) is "inherit"', () => {
    const result = checkExecSyncStdio(
      "fixture.ts",
      'import { execFileSync } from "node:child_process";\n' +
        'execFileSync("git", ["status"], { stdio: ["ignore", "pipe", "inherit"] });\n',
    );
    expect(result.totalCallSites).toBe(1);
    expect(result.violations).toHaveLength(1);
  });

  it("flags execFileSync.call(...)", () => {
    const result = checkExecSyncStdio(
      "fixture.ts",
      'import { execFileSync } from "node:child_process";\n' +
        'execFileSync.call(null, "git", ["status"]);\n',
    );
    expect(result.totalCallSites).toBeGreaterThan(0);
    expect(result.violations.length).toBeGreaterThan(0);
  });

  it('flags cp["execFileSync"](...) (computed member access)', () => {
    const result = checkExecSyncStdio(
      "fixture.ts",
      'import * as cp from "node:child_process";\n' +
        'cp["execFileSync"]("git", ["status"]);\n',
    );
    expect(result.totalCallSites).toBeGreaterThan(0);
    expect(result.violations.length).toBeGreaterThan(0);
  });

  it("flags a local alias: const run = execFileSync; run(...)", () => {
    const result = checkExecSyncStdio(
      "fixture.ts",
      'import { execFileSync } from "node:child_process";\n' +
        "const run = execFileSync;\n" +
        'run("git", ["status"]);\n',
    );
    expect(result.totalCallSites).toBeGreaterThan(0);
    expect(result.violations.length).toBeGreaterThan(0);
  });

  it("flags spawnSync(...)", () => {
    const result = checkExecSyncStdio(
      "fixture.ts",
      'import { spawnSync } from "node:child_process";\n' +
        'spawnSync("git", ["status"]);\n',
    );
    expect(result.totalCallSites).toBeGreaterThan(0);
    expect(result.violations.length).toBeGreaterThan(0);
  });
});
