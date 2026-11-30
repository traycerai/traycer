/**
 * The client compatibility epoch a released baseline's clients declare, read
 * from that baseline's own `client-identity.ts` at its commit.
 *
 * Read from git rather than from the baseline's protocol surface, because a
 * surface may come from a release asset published before surfaces carried an
 * epoch. A commit whose tree has no such file, or no epoch constant in it,
 * predates the field: its clients declare nothing, which a host reads as the
 * legacy epoch 1. A commit that cannot be read at all is an error, never
 * epoch 1.
 *
 *   bun run protocol/scripts/compat/baseline-client-epoch.ts <sha>
 *
 * Prints the epoch as a bare integer.
 */
import { spawnSync } from "node:child_process";
import { GIT_OUTPUT_MAX_BUFFER_BYTES } from "../../../scripts/git-output-limit.cjs";

const CLIENT_IDENTITY_PATH = "protocol/src/framework/client-identity.ts";
const LEGACY_EPOCH = 1;
const EPOCH_DECLARATION =
  /^export const CURRENT_CLIENT_COMPATIBILITY_EPOCH = (\d+);$/m;

/** The declared epoch in a `client-identity.ts` source, or `null` for a file without one. */
export function clientEpochFromIdentitySource(source: string | null): number {
  if (source === null) return LEGACY_EPOCH;
  const match = EPOCH_DECLARATION.exec(source);
  return match === null ? LEGACY_EPOCH : Number(match[1]);
}

function git(
  repoDir: string,
  args: readonly string[],
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync("git", args, {
    cwd: repoDir,
    encoding: "utf8",
    maxBuffer: GIT_OUTPUT_MAX_BUFFER_BYTES,
  });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

export function readBaselineClientEpoch(repoDir: string, sha: string): number {
  if (git(repoDir, ["cat-file", "-e", `${sha}^{commit}`]).status !== 0) {
    throw new Error(`baseline commit ${sha} is not in this repository`);
  }
  if (
    git(repoDir, ["cat-file", "-e", `${sha}:${CLIENT_IDENTITY_PATH}`])
      .status !== 0
  ) {
    return clientEpochFromIdentitySource(null);
  }
  const shown = git(repoDir, ["show", `${sha}:${CLIENT_IDENTITY_PATH}`]);
  if (shown.status !== 0) {
    throw new Error(
      `could not read ${CLIENT_IDENTITY_PATH} at ${sha}: ${shown.stderr.trim()}`,
    );
  }
  return clientEpochFromIdentitySource(shown.stdout);
}

if (import.meta.main) {
  const sha = process.argv[2];
  if (sha === undefined || sha.length === 0) {
    process.stderr.write(
      "Usage: bun run protocol/scripts/compat/baseline-client-epoch.ts <sha>\n",
    );
    process.exit(1);
  }
  process.stdout.write(
    `${String(readBaselineClientEpoch(process.cwd(), sha))}\n`,
  );
}
