import { readFileSync } from "node:fs";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { errorCode } from "./credentials-fs";

export type CliAuthMode = "interactive" | "managed" | "unreadable";

// A managed workspace call sends the host credential and any agent task
// capability to the loopback peer, using the ordinary agent path's loopback trust.
// Opting a shared computer into managed mode requires authenticated peer proof for both.
export async function readCliAuthMode(
  hostDataDir: string,
): Promise<CliAuthMode> {
  try {
    return classifyMarker(await readFile(markerPath(hostDataDir), "utf8"));
  } catch (error) {
    return classifyMarkerError(error);
  }
}

/** CLI mode selection must precede the personal path's first await. */
export function readCliAuthModeSync(hostDataDir: string): CliAuthMode {
  try {
    return classifyMarker(readFileSync(markerPath(hostDataDir), "utf8"));
  } catch (error) {
    return classifyMarkerError(error);
  }
}

const MANAGED_MARKER = "managed\n";

/**
 * Marks the command line of the host whose data directory is `hostDataDir` as
 * managed: the machine holds no person's sign-in, so its command line acts
 * through the host's own door. The sandbox images write the same file at
 * install; a host that is the only writer at its boot (the Automations pod)
 * calls this. Replaced in one rename, so a reader never sees half of it.
 */
export async function writeManagedCliAuthMode(
  hostDataDir: string,
): Promise<void> {
  const marker = markerPath(hostDataDir);
  const staged = `${marker}.${process.pid}.tmp`;
  await writeFile(staged, MANAGED_MARKER, { mode: 0o644 });
  await rename(staged, marker);
}

function markerPath(hostDataDir: string): string {
  return join(hostDataDir, "cli-auth-mode");
}

function classifyMarker(marker: string): CliAuthMode {
  return marker === MANAGED_MARKER ? "managed" : "interactive";
}

function classifyMarkerError(error: unknown): CliAuthMode {
  const code = errorCode(error);
  return code === "ENOENT" || code === "ENOTDIR" ? "interactive" : "unreadable";
}
