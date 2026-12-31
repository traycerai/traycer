import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";

const DARWIN_SYSCTL_TIMEOUT_MS = 2_000;

// Neither the value nor a failed read changes while this process lives, so
// both are kept.
let linuxBootId: string | null | undefined;
let bootId: Promise<string | null> | undefined;

/** `/proc/sys/kernel/random/boot_id`, or `null` where it cannot be read. */
export function readLinuxBootId(): string | null {
  if (linuxBootId === undefined) {
    try {
      linuxBootId = nonEmpty(
        readFileSync("/proc/sys/kernel/random/boot_id", "utf8"),
      );
    } catch {
      linuxBootId = null;
    }
  }
  return linuxBootId;
}

/**
 * Which boot of this machine is running. Linux and macOS draw a new id at
 * every boot, and a machine that resumes from memory keeps its own.
 *
 * `null` means unknown: always on Windows, which has no such id here, and
 * wherever the read fails. A caller must then conclude nothing from it.
 */
export function currentBootId(): Promise<string | null> {
  bootId ??= readBootId(process.platform);
  return bootId;
}

/** Makes this process read as running in the named boot; `undefined` ends it. */
export function __setBootIdForTest(value: string | null | undefined): void {
  bootId = value === undefined ? undefined : Promise.resolve(value);
}

async function readBootId(platform: NodeJS.Platform): Promise<string | null> {
  if (platform === "linux") return readLinuxBootId();
  if (platform !== "darwin") return null;
  return new Promise((resolve) => {
    execFile(
      "/usr/sbin/sysctl",
      ["-n", "kern.bootsessionuuid"],
      { encoding: "utf8", timeout: DARWIN_SYSCTL_TIMEOUT_MS },
      (err, out) => resolve(err === null ? nonEmpty(out) : null),
    );
  });
}

function nonEmpty(text: string): string | null {
  const trimmed = text.trim();
  return trimmed.length > 0 ? trimmed : null;
}
