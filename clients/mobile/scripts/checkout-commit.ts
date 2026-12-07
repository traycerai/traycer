import { execFileSync } from "node:child_process";

/**
 * The HEAD commit of the git checkout holding `directory`, or `""` when git
 * cannot say (no git, not a repository, a checkout git refuses to read).
 *
 * Asked from the mobile workspace, this names the code the bundle is built
 * from: the open-source checkout, not the internal repository that pins it.
 * The release lanes check that out either as the pinned submodule or, for a
 * combined release, as a separate `oss_ref` checkout over the same path - both
 * shallow and detached, and both answer here with the commit actually built.
 * The workflow's `GITHUB_SHA` names neither.
 *
 * Never throws: a missing commit only leaves the Sentry `commit` tag off, which
 * is no reason to fail a release build.
 */
export function checkoutCommit(directory: string): string {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: directory,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}
