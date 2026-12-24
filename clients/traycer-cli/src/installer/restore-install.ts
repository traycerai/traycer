import { randomUUID } from "node:crypto";
import { access, readFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative } from "node:path";
import { executableMatches } from "@traycer-clients/shared/host-version/file-sha256";
import type { Environment } from "../runner/environment";
import { hostInstallDir } from "../store/paths";
import { listAsideDirsNewestFirst } from "./aside-dirs";
import { currentInstallArch, currentInstallPlatform } from "./install";
import { renameWithRetry } from "./rename-retry";
import { flushRename } from "./flush-tree";

export type InstallRestoreOutcome =
  /** No earlier install lies beside `install/`. */
  | { readonly kind: "no-aside" }
  /** `install/` is there and its executable is the recorded one. */
  | { readonly kind: "intact" }
  | {
      readonly kind: "restored";
      readonly version: string;
      /** What `install/` named before; `null` when it was gone or unreadable. */
      readonly replacedVersion: string | null;
    }
  /** `install/` is gone or damaged, and so is every earlier one. */
  | { readonly kind: "none-usable" };

/**
 * Puts the newest earlier install (`install.old-*`) back when `install/` is
 * gone or its executable is not the recorded one: what a swap leaves behind
 * when the machine goes down in the middle of it.
 *
 * The only restore there is, so nothing sweeps `install.old-*` before asking
 * here. A damaged `install/` moves to a `.dead-*` name first and is deleted by
 * a later sweep, never before the earlier one is in its place. The caller
 * holds the locks an install change needs.
 */
export async function restoreInstallFromAside(
  environment: Environment,
  verifyMutationCapability: () => Promise<void>,
): Promise<InstallRestoreOutcome> {
  const installDir = hostInstallDir(environment);
  const asides = await listAsideDirsNewestFirst(installDir, "old-");
  if (asides.length === 0) return { kind: "no-aside" };
  const placed = await readInstallAt(installDir, installDir);
  if (placed !== null && (await placed.executableIntact())) {
    return { kind: "intact" };
  }
  for (const aside of asides) {
    const candidate = await readInstallAt(aside, installDir);
    if (candidate === null || !(await candidate.executableIntact())) continue;
    if (await pathExists(installDir)) {
      await renameWithRetry(
        installDir,
        `${installDir}.dead-${Date.now()}-${randomUUID()}`,
        verifyMutationCapability,
      );
    }
    await renameWithRetry(aside, installDir, verifyMutationCapability);
    await flushRename(dirname(installDir));
    return {
      kind: "restored",
      version: candidate.version,
      replacedVersion: placed?.version ?? null,
    };
  }
  return { kind: "none-usable" };
}

/**
 * The install a directory holds, read from its own `install.json`, or `null`
 * when that file is unreadable or names another machine. Lighter than
 * `readHostInstallRecord`, which reads one fixed path and throws. The recorded
 * path always lies under `install/`, wherever the directory is now.
 */
async function readInstallAt(
  dir: string,
  installDir: string,
): Promise<{
  readonly version: string;
  readonly executableIntact: () => Promise<boolean>;
} | null> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(join(dir, "install.json"), "utf8"));
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.version !== "string") return null;
  if (obj.platform !== currentInstallPlatform()) return null;
  if (obj.arch !== currentInstallArch()) return null;
  if (typeof obj.executablePath !== "string") return null;
  const executable = relative(installDir, obj.executablePath);
  if (executable.startsWith("..") || isAbsolute(executable)) return null;
  const attested =
    typeof obj.executableSha256 === "string" ? obj.executableSha256 : null;
  return {
    version: obj.version,
    executableIntact: () => executableMatches(join(dir, executable), attested),
  };
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
