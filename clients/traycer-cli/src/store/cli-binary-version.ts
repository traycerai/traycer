import { execFile } from "node:child_process";
import { isAbsolute } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

// Generous for a cold ~100 MB binary. A binary that overruns reads as "version
// unknown", which lets the caller decide how to proceed.
const CLI_VERSION_TIMEOUT_MS = 5_000;

// Treat the executable’s output as untrusted and accept only one short token.
const PRINTABLE_VERSION = /^[\w.+-]{1,64}$/u;

export async function readCliBinaryVersion(
  binary: string,
): Promise<string | null> {
  if (!isAbsolute(binary)) return null;
  try {
    const { stdout } = await execFileAsync(binary, ["--version"], {
      encoding: "utf8",
      timeout: CLI_VERSION_TIMEOUT_MS,
      // SIGKILL: a child that ignores SIGTERM holds this call for as long as it
      // lives, however short the timeout.
      killSignal: "SIGKILL",
      windowsHide: true,
    });
    const version = stdout.trim();
    return PRINTABLE_VERSION.test(version) ? version : null;
  } catch {
    return null;
  }
}
