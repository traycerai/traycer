import { randomUUID } from "node:crypto";
import { access } from "node:fs/promises";
import { dirname, isAbsolute, join, relative } from "node:path";
import {
  executableState,
  isNoFileError,
} from "@traycer-clients/shared/host-version/file-sha256";
import {
  readHostInstallRecordAtPath,
  type HostInstallRecord,
} from "@traycer/protocol/config/installation";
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
      /**
       * A newer earlier install was passed over because a read in it was
       * refused. It may be whole, so this pass must not sweep it.
       */
      readonly unreadAside: boolean;
    }
  /** `install/` is gone or damaged, and so is every earlier one. */
  | { readonly kind: "none-usable" }
  /**
   * A read was refused, so nobody can say which install is whole. Nothing was
   * moved, and nothing may be swept: an earlier install may still be needed.
   */
  | { readonly kind: "unread" };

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
  const placed = await inspectInstall(installDir, installDir);
  if (placed.state === "whole") return { kind: "intact" };
  if (placed.state === "unread") return { kind: "unread" };
  let unreadAside = false;
  for (const aside of asides) {
    const candidate = await inspectInstall(aside, installDir);
    if (candidate.state === "unread") unreadAside = true;
    if (candidate.state !== "whole") continue;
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
      replacedVersion: placed.version,
      unreadAside,
    };
  }
  return { kind: unreadAside ? "unread" : "none-usable" };
}

type InspectedInstall =
  | { readonly state: "whole"; readonly version: string }
  | { readonly state: "damaged"; readonly version: string | null }
  | { readonly state: "unread" };

/**
 * The install a directory holds, by its own `install.json`. The recorded path
 * always lies under `install/`, wherever the directory is now.
 */
async function inspectInstall(
  dir: string,
  installDir: string,
): Promise<InspectedInstall> {
  let record: HostInstallRecord | null;
  try {
    record = await readHostInstallRecordAtPath(join(dir, "install.json"));
  } catch (cause) {
    // Half a file is damage, and so is no file where one belongs. A record
    // this version cannot make sense of may come from a newer one, and is no
    // more damage than a refused read.
    return cause instanceof SyntaxError || isNoFileError(cause)
      ? { state: "damaged", version: null }
      : { state: "unread" };
  }
  if (
    record === null ||
    record.platform !== currentInstallPlatform() ||
    record.arch !== currentInstallArch()
  ) {
    return { state: "damaged", version: null };
  }
  const executable = relative(installDir, record.executablePath);
  if (executable.startsWith("..") || isAbsolute(executable)) {
    return { state: "damaged", version: null };
  }
  const state = await executableState(
    join(dir, executable),
    record.executableSha256,
  );
  return state === "unread" ? { state } : { state, version: record.version };
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
