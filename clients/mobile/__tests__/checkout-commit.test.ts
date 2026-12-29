import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GIT_OUTPUT_MAX_BUFFER_BYTES } from "../../../scripts/git-output-limit.cjs";
import { checkoutCommit } from "../scripts/checkout-commit";

const GIT_CONFIG = [
  "-c",
  "user.name=Checkout Commit Test",
  "-c",
  "user.email=checkout-commit@example.invalid",
  "-c",
  "commit.gpgsign=false",
  "-c",
  "maintenance.auto=false",
  "-c",
  "gc.auto=0",
  // Git 2.38+ refuses a `file://` submodule clone unless the caller allows it.
  "-c",
  "protocol.file.allow=always",
];

const directories: string[] = [];

function git(cwd: string, args: readonly string[]): string {
  return execFileSync("git", [...GIT_CONFIG, ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: GIT_OUTPUT_MAX_BUFFER_BYTES,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function scratch(prefix: string): string {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  directories.push(directory);
  return directory;
}

function initRepo(directory: string): void {
  mkdirSync(directory, { recursive: true });
  git(directory, ["init", "-q"]);
}

function commitFile(repo: string, contents: string, message: string): string {
  writeFileSync(join(repo, "README"), contents);
  git(repo, ["add", "README"]);
  git(repo, ["commit", "-qm", message]);
  return git(repo, ["rev-parse", "HEAD"]);
}

/** The nearest `.git` at or above `directory`, if this tree sits inside one. */
function repositoryParent(directory: string): string | undefined {
  let current = directory;
  for (;;) {
    if (existsSync(join(current, ".git"))) return current;
    const parent = dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

afterEach(() => {
  for (const directory of directories) {
    rmSync(directory, { recursive: true, force: true });
  }
  directories.length = 0;
});

describe("checkoutCommit", () => {
  it("returns HEAD when asked from a nested directory of a normal checkout", () => {
    const repo = scratch("checkout-commit-repo-");
    initRepo(repo);
    const head = commitFile(repo, "mobile\n", "mobile");
    const nested = join(repo, "clients", "mobile");
    mkdirSync(nested, { recursive: true });

    expect(checkoutCommit(nested)).toBe(head);
  });

  it("returns the fetched sha of a detached depth-1 checkout", () => {
    const root = scratch("checkout-commit-lane-");
    const origin = join(root, "origin");
    const lane = join(root, "lane");
    initRepo(origin);
    const sha = commitFile(origin, "release\n", "release");
    initRepo(lane);
    git(lane, ["fetch", "--depth", "1", `file://${origin}`, sha]);
    git(lane, ["checkout", "--detach", "FETCH_HEAD"]);

    expect(checkoutCommit(lane)).toBe(sha);
  });

  it("returns the submodule commit when .git is a file pointing at the superproject", () => {
    const root = scratch("checkout-commit-sub-");
    const origin = join(root, "origin");
    const superproject = join(root, "super");
    initRepo(origin);
    const submoduleCommit = commitFile(origin, "sub\n", "sub");
    initRepo(superproject);
    commitFile(superproject, "super\n", "super");
    git(superproject, ["submodule", "add", `file://${origin}`, "vendor"]);
    git(superproject, ["add", "-A"]);
    git(superproject, ["commit", "-qm", "add submodule"]);
    const superCommit = git(superproject, ["rev-parse", "HEAD"]);
    const vendor = join(superproject, "vendor");
    const nested = join(vendor, "clients", "mobile");
    mkdirSync(nested, { recursive: true });

    expect(statSync(join(vendor, ".git")).isFile()).toBe(true);
    expect(checkoutCommit(nested)).toBe(submoduleCommit);
    expect(submoduleCommit).not.toBe(superCommit);
  });

  it("returns an empty string outside any repository", () => {
    const outside = scratch("checkout-commit-outside-");

    expect(repositoryParent(outside)).toBeUndefined();
    expect(checkoutCommit(outside)).toBe("");
  });
});
