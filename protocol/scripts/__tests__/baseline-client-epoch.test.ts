import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readBaselineClientEpoch } from "../compat/baseline-client-epoch";

let repository: string | null = null;

afterEach(() => {
  if (repository !== null) rmSync(repository, { recursive: true, force: true });
  repository = null;
});

function commitIdentity(source: string | null): string {
  if (repository === null) {
    repository = mkdtempSync(join(tmpdir(), "baseline-client-epoch-"));
    execFileSync("git", ["init", "-q"], { cwd: repository });
    execFileSync("git", ["config", "maintenance.auto", "false"], {
      cwd: repository,
    });
    execFileSync("git", ["config", "gc.auto", "0"], { cwd: repository });
    execFileSync("git", ["config", "user.email", "tests@example.invalid"], {
      cwd: repository,
    });
    execFileSync("git", ["config", "user.name", "Protocol test"], {
      cwd: repository,
    });
  }
  const identityPath = join(
    repository,
    "protocol/src/framework/client-identity.ts",
  );
  mkdirSync(join(repository, "protocol/src/framework"), { recursive: true });
  if (source === null) {
    rmSync(identityPath, { force: true });
  } else {
    writeFileSync(identityPath, source);
  }
  writeFileSync(join(repository, "content"), String(Date.now()));
  execFileSync("git", ["add", "-A"], { cwd: repository });
  execFileSync("git", ["commit", "-qm", "fixture"], { cwd: repository });
  return execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repository,
    encoding: "utf8",
  }).trim();
}

function repoDir(): string {
  if (repository === null) throw new Error("test repository was not created");
  return repository;
}

describe("readBaselineClientEpoch", () => {
  it("uses the legacy epoch when the committed file or constant is absent", () => {
    const withoutFile = commitIdentity(null);
    expect(readBaselineClientEpoch(repoDir(), withoutFile)).toBe(1);
    const withoutConstant = commitIdentity("export const unrelated = 3;\n");
    expect(readBaselineClientEpoch(repoDir(), withoutConstant)).toBe(1);
  });

  it("reads the epoch from the baseline commit and rejects an unknown commit", () => {
    const sha = commitIdentity(
      "export const CURRENT_CLIENT_COMPATIBILITY_EPOCH = 7;\n",
    );
    expect(readBaselineClientEpoch(repoDir(), sha)).toBe(7);
    expect(() => readBaselineClientEpoch(repoDir(), "unknown-sha")).toThrow(
      /not in this repository/u,
    );
  });

  it.each([
    "export const CURRENT_CLIENT_COMPATIBILITY_EPOCH = 4 as const;\n",
    "export const CURRENT_CLIENT_COMPATIBILITY_EPOCH = 4;\nexport const CURRENT_CLIENT_COMPATIBILITY_EPOCH = 5;\n",
  ])("rejects an unrecognized epoch declaration", (source) => {
    const sha = commitIdentity(source);
    expect(() => readBaselineClientEpoch(repoDir(), sha)).toThrow(
      /cannot read the client epoch/u,
    );
  });
});
