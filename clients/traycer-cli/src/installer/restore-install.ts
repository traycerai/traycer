import {
  assertTeamCustodyFloor,
  isStoreFormatFloorRefusal,
} from "../host/team-custody-floor";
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
import { CLI_ERROR_CODES, cliError } from "../runner/errors";
import {
  hostHomeDir,
  hostInstallDir,
  hostInstallRecordPath,
} from "../store/paths";
import { listAsideDirsNewestFirst } from "./aside-dirs";
import { currentInstallArch, currentInstallPlatform } from "./install";
import { renameWithRetry } from "./rename-retry";
import { flushRename } from "./flush-tree";

export type InstallRecoveryPolicy = "preserve" | "newest-whole";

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
      /** A newer copy could not be read and may still be needed. */
      readonly unreadAside: boolean;
    }
  /** `install/` is gone or damaged, and so is every earlier one. */
  | { readonly kind: "none-usable" }
  /**
   * A read was refused, so nobody can say which install is whole. Nothing was
   * moved, and nothing may be swept: an earlier install may still be needed.
   */
  | { readonly kind: "unread" }
  /** Only incompatible backups remain. Keep the stage for a fresh repair. */
  | { readonly kind: "held" };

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
  policy: InstallRecoveryPolicy,
): Promise<InstallRestoreOutcome> {
  const installDir = hostInstallDir(environment);
  const asides = await listAsideDirsNewestFirst(installDir, "old-");
  if (asides.length === 0) return { kind: "no-aside" };
  const placed = await inspectInstall(installDir, installDir, policy);
  if (placed.state === "whole") return { kind: "intact" };
  if (placed.state === "unread") {
    if (policy === "preserve") return refuseInstallRecovery(environment);
    return { kind: "unread" };
  }
  let skipped: "unread" | "held" | null = null;
  for (const aside of asides) {
    const candidate = await inspectInstall(aside, installDir, policy);
    if (candidate.state === "unread") {
      if (policy === "preserve") return refuseInstallRecovery(environment);
      skipped = "unread";
    }
    if (candidate.state !== "whole") continue;
    // A later refusal cannot undo a rename: the next pass would accept
    // the promoted version as the installed one.
    if (
      policy === "preserve" &&
      placed.version !== null &&
      placed.version !== candidate.version
    ) {
      return refuseInstallRecovery(environment);
    }
    const verifyCandidate = async (): Promise<void> => {
      await verifyMutationCapability();
      await assertTeamCustodyFloor(hostHomeDir(environment), candidate);
    };
    let displaced: string | null = null;
    try {
      if (await pathExists(installDir)) {
        const dead = `${installDir}.dead-${Date.now()}-${randomUUID()}`;
        await renameWithRetry(installDir, dead, verifyCandidate);
        displaced = dead;
      }
      await renameWithRetry(aside, installDir, verifyCandidate);
    } catch (cause) {
      if (!isStoreFormatFloorRefusal(cause)) throw cause;
      // Undo only our own move. Returning the original bytes is independent
      // of whether the service is allowed to launch them.
      if (displaced !== null) {
        await renameWithRetry(displaced, installDir, verifyMutationCapability);
        await flushRename(dirname(installDir));
      }
      if (policy === "preserve") throw cause;
      skipped ??= "held";
      continue;
    }
    await flushRename(dirname(installDir));
    return {
      kind: "restored",
      version: candidate.version,
      replacedVersion: placed.version,
      unreadAside: skipped === "unread",
    };
  }
  if (policy === "preserve") return refuseInstallRecovery(environment);
  return { kind: skipped ?? "none-usable" };
}

export function refuseInstallRecovery(environment: Environment): never {
  const path = hostInstallRecordPath(environment);
  throw cliError({
    code: CLI_ERROR_CODES.HOST_INSTALL_RECORD_INVALID,
    message: `host install record ${path} is invalid; refusing to overwrite`,
    details: { path },
    exitCode: 1,
  });
}

type InstallCandidate =
  | {
      readonly state: "recorded";
      readonly executableSha256: string | null;
      readonly version: string;
      readonly executablePath: string;
    }
  | { readonly state: "damaged"; readonly version: string | null }
  | { readonly state: "unread" };

/**
 * The install a directory holds, by its own `install.json`. The recorded path
 * always lies under `install/`, wherever the directory is now.
 */
export async function readInstallCandidate(
  dir: string,
  installDir: string,
  policy: InstallRecoveryPolicy,
): Promise<InstallCandidate> {
  let record: HostInstallRecord | null;
  try {
    record = await readHostInstallRecordAtPath(join(dir, "install.json"));
  } catch (cause) {
    // A partial record can hide a version that must be preserved.
    return (cause instanceof SyntaxError && policy === "newest-whole") ||
      isNoFileError(cause)
      ? { state: "damaged", version: null }
      : { state: "unread" };
  }
  if (
    record === null ||
    record.platform !== currentInstallPlatform() ||
    record.arch !== currentInstallArch()
  ) {
    return { state: "damaged", version: record?.version ?? null };
  }
  const executable = relative(installDir, record.executablePath);
  if (executable.startsWith("..") || isAbsolute(executable)) {
    return { state: "damaged", version: record.version };
  }
  return {
    state: "recorded",
    version: record.version,
    executablePath: join(dir, executable),
    executableSha256: record.executableSha256,
  };
}

async function inspectInstall(
  dir: string,
  installDir: string,
  policy: InstallRecoveryPolicy,
) {
  const candidate = await readInstallCandidate(dir, installDir, policy);
  if (candidate.state !== "recorded") return candidate;
  const state = await executableState(
    candidate.executablePath,
    candidate.executableSha256,
  );
  return state === "unread"
    ? ({ state } as const)
    : ({ ...candidate, state } as const);
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
