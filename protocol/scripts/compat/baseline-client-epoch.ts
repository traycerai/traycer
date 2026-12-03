/**
 * The client compatibility epoch a released baseline's clients declare, read
 * from that baseline's own `client-identity.ts` at its commit.
 *
 * The fallback for a surface that does not carry the epoch of the build it
 * was dumped from (`clientCompatibilityEpoch`, which surfaces dumped before
 * epoch 4 lack). A commit whose tree has no such file, or never names the
 * constant, predates the field: its clients declare nothing, which a host
 * reads as the legacy epoch 1. A commit that cannot be read, or a declaration
 * in an unrecognized shape, is an error, never epoch 1.
 *
 *   bun run protocol/scripts/compat/baseline-client-epoch.ts <sha>
 *
 * Prints the epoch as a bare integer.
 */
import { spawnSync } from "node:child_process";
import { GIT_OUTPUT_MAX_BUFFER_BYTES } from "../../../scripts/git-output-limit.cjs";

const CLIENT_IDENTITY_PATH = "protocol/src/framework/client-identity.ts";
const LEGACY_EPOCH = 1;
const EPOCH_NAME = "CURRENT_CLIENT_COMPATIBILITY_EPOCH";
/** The release preflight's grammar (`client-identity-policy.cjs`), so the two agree. */
const EPOCH_DECLARATION =
  /export const CURRENT_CLIENT_COMPATIBILITY_EPOCH\s*=\s*(\d+)\s*;/gu;

/**
 * The declared epoch in a `client-identity.ts` source, or the legacy epoch for
 * a file that never names it. A file that names it in any shape other than
 * exactly one declaration throws: reading it as epoch 1 would hold a current
 * baseline to the status-only surface.
 */
export function clientEpochFromIdentitySource(source: string | null): number {
  if (source === null || !source.includes(EPOCH_NAME)) return LEGACY_EPOCH;
  const matches = [...source.matchAll(EPOCH_DECLARATION)];
  if (matches.length !== 1) {
    throw new Error(
      `expected exactly one 'export const ${EPOCH_NAME} = <integer>;', found ${String(matches.length)}`,
    );
  }
  const epoch = Number(matches[0][1]);
  if (!Number.isSafeInteger(epoch) || epoch < 1) {
    throw new Error(`${EPOCH_NAME} must be a positive safe integer`);
  }
  return epoch;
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

function gitOrThrow(repoDir: string, args: readonly string[]): string {
  const result = git(repoDir, args);
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr.trim()}`);
  }
  return result.stdout;
}

export function readBaselineClientEpoch(repoDir: string, sha: string): number {
  if (git(repoDir, ["cat-file", "-e", `${sha}^{commit}`]).status !== 0) {
    throw new Error(`baseline commit ${sha} is not in this repository`);
  }
  // Listed rather than probed: an absent path lists nothing, and only that
  // reads as the legacy epoch. Any git failure throws.
  const listed = gitOrThrow(repoDir, [
    "ls-tree",
    "--name-only",
    sha,
    "--",
    CLIENT_IDENTITY_PATH,
  ]).trim();
  if (listed.length === 0) return clientEpochFromIdentitySource(null);
  try {
    return clientEpochFromIdentitySource(
      gitOrThrow(repoDir, ["show", `${sha}:${CLIENT_IDENTITY_PATH}`]),
    );
  } catch (error) {
    throw new Error(
      `cannot read the client epoch of baseline ${sha}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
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
