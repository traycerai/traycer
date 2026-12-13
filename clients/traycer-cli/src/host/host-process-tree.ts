import { readFile } from "node:fs/promises";
import type { Environment } from "../runner/environment";
import { CLI_ERROR_CODES, cliError, type CliError } from "../runner/errors";
import { serviceLabelFor } from "../service/label";
import { readParentPidWithPs } from "../service/platforms/macos";
import { windowsHostIsAncestor } from "../service/platforms/windows";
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

async function posixHostIsAncestor(hostPid: number): Promise<boolean> {
  let pid = process.pid;
  const seen = new Set<number>();
  while (pid > 1 && seen.size < MAX_ANCESTORS && !seen.has(pid)) {
    seen.add(pid);
    const parent =
      process.platform === "linux"
        ? await linuxParentPid(pid)
        : await readParentPidWithPs(pid, runCommand);
    if (parent === null || !Number.isSafeInteger(parent) || parent <= 0) break;
    if (parent === hostPid) return true;
    pid = parent;
  }
  return false;
}

export async function insideHostTree(
  environment: Environment,
): Promise<boolean> {
  // Fail open. This guard only prevents the host from killing the CLI that
  // still has to finish the restart. An unknown chain keeps the existing path.
  try {
    const host = await readHostPidMetadata(environment);
    if (host === null || host.pid === process.pid) return false;
    const ancestor =
      process.platform === "win32"
        ? await windowsHostIsAncestor(
            serviceLabelFor(environment),
            host.pid,
            MAX_ANCESTORS,
            runCommand,
          )
        : await posixHostIsAncestor(host.pid);
    return ancestor && !(await publishedHostProcessGoneAsync(host));
  } catch {
    return false;
  }
}

export function forceInsideHostTreeError(
  command: "host update" | "host restart",
): CliError {
  const action = command === "host update" ? "Force update…" : "Force restart…";
  return cliError({
    code: CLI_ERROR_CODES.HOST_FORCE_INSIDE_HOST_TREE,
    message: `Stopping the host would end this command before it finishes. Choose ${action} in the Traycer app under Settings → this host → Updates, or run the same command from a shell outside Traycer.`,
    details: null,
    exitCode: 1,
  });
}
