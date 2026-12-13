import { readFile } from "node:fs/promises";
import type { Environment } from "../runner/environment";
import { CLI_ERROR_CODES, cliError, type CliError } from "../runner/errors";
import { readParentPidWithPs } from "../service/platforms/macos";
import { runCommand } from "../service/process-runner";
import {
  publishedHostProcessGoneAsync,
  readHostPidMetadata,
} from "./pid-metadata";

const MAX_ANCESTORS = 64;

async function linuxParentPid(pid: number): Promise<number | null> {
  const stat = await readFile(`/proc/${pid}/stat`, "utf8");
  // Field 2 (comm) can contain spaces and ')'. After its last ')' come
  // the state and then the parent pid (field 4).
  const end = stat.lastIndexOf(")");
  if (end < 0) return null;
  const parent = /^\s+\S\s+(\d+)(?:\s|$)/u.exec(stat.slice(end + 1));
  return parent === null ? null : Number(parent[1]);
}

export async function posixHostAncestry(
  environment: Environment,
): Promise<"direct" | "indirect" | null> {
  // Fail open. This guard only prevents the host from killing the CLI that
  // still has to finish the restart. An unknown chain keeps the existing path.
  try {
    const host = await readHostPidMetadata(environment);
    if (host === null || host.pid === process.pid) return null;
    let pid = process.pid;
    const seen = new Set<number>();
    while (pid > 1 && seen.size < MAX_ANCESTORS && !seen.has(pid)) {
      seen.add(pid);
      const parent =
        process.platform === "linux"
          ? await linuxParentPid(pid)
          : await readParentPidWithPs(pid, runCommand);
      if (parent === null || !Number.isSafeInteger(parent) || parent <= 0)
        break;
      if (parent === host.pid) {
        if (await publishedHostProcessGoneAsync(host)) return null;
        return pid === process.pid ? "direct" : "indirect";
      }
      pid = parent;
    }
    return null;
  } catch {
    return null;
  }
}

export function forceInsideHostTreeError(
  command: "host update" | "host restart",
): CliError {
  const advice =
    command === "host update"
      ? "Choose Force update… in the Traycer app under Settings → this host → Updates, or run the same command from a shell outside Traycer."
      : "Run the same command from a shell outside Traycer, or restart the host in the Traycer app once its work finishes.";
  return cliError({
    code: CLI_ERROR_CODES.HOST_FORCE_INSIDE_HOST_TREE,
    message: `Stopping the host would end this command before it finishes. ${advice}`,
    details: null,
    exitCode: 1,
  });
}
