import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";

/**
 * The `supervisor.json` shapes that stay unreadable until someone changes them:
 * a command over one goes on as it does with no record. A FIFO needs a POSIX
 * system, and a mode-000 file is readable by root.
 */
export const LASTING_SUPERVISOR_KINDS = [
  "symlink",
  "directory",
  ...(process.platform === "win32" ? [] : ["fifo"]),
  ...(typeof process.getuid === "function" && process.getuid() === 0
    ? []
    : ["mode-000"]),
] as const;

export type LastingSupervisorKind = (typeof LASTING_SUPERVISOR_KINDS)[number];

export function writeLastingSupervisorRecord(
  path: string,
  kind: LastingSupervisorKind,
): void {
  rmSync(path, { recursive: true, force: true });
  switch (kind) {
    case "symlink":
      symlinkSync("missing-target", path);
      return;
    case "directory":
      mkdirSync(path);
      return;
    case "fifo":
      execFileSync("mkfifo", [path]);
      return;
    case "mode-000":
      writeFileSync(path, "record");
      chmodSync(path, 0);
      return;
  }
}
