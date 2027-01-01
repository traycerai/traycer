import {
  readHostPidMetadataEvidence,
  publishedHostProcessGoneAsync,
} from "../host/pid-metadata";
import { setHeldHostVersion } from "../host/held-host-version";
import { missingRuntimeFile, requiredRuntimeFiles } from "./runtime-files";
import { randomUUID } from "node:crypto";
import { access } from "node:fs/promises";
import { dirname, isAbsolute, join, relative } from "node:path";
import {
  executableState,
  isNoFileError,
} from "@traycer-clients/shared/host-version/file-sha256";
import {
  readHostInstallRecordAtPath,
  readHostHeldVersion,
  type HostInstallRecord,
} from "@traycer/protocol/config/installation";
import type { Environment } from "../runner/environment";
import { CLI_ERROR_CODES, cliError } from "../runner/errors";
import { hostInstallDir, hostInstallRecordPath } from "../store/paths";
import { listAsideDirsNewestFirst } from "./aside-dirs";
import { currentInstallArch, currentInstallPlatform } from "./install";
import { renameWithRetry } from "./rename-retry";
import { flushRename } from "./flush-tree";

export type InstallRecoveryPolicy = "preserve" | "newest-whole";

export type InstallRestoreOutcome =
  /** No earlier install lies beside `install/`. */
  | { readonly kind: "no-aside" }
  /** `install/` has the recorded executable and required runtime files. */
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
 * gone, its executable changed or its runtime is incomplete: what a swap leaves behind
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
  let unreadAside = false;
  for (const aside of asides) {
    const candidate = await inspectInstall(aside, installDir, policy);
    if (candidate.state === "unread") {
      if (policy === "preserve") return refuseInstallRecovery(environment);
      unreadAside = true;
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
    const held = placed.installId
      ? await readHostHeldVersion(environment)
      : null;
    const carryHold =
      held !== null &&
      held.installId === placed.installId &&
      held.version === placed.version;
    if (
      carryHold &&
      (candidate.version !== placed.version || !candidate.installId)
    )
      return refuseInstallRecovery(environment);
    if (await pathExists(installDir)) {
      await renameWithRetry(
        installDir,
        `${installDir}.dead-${Date.now()}-${randomUUID()}`,
        async () => {
          await verifyMutationCapability();
          // Recovery does not stop a service. An idle host can take new
          // work at any time, so only displace a demonstrably inactive one.
          const pid = await readHostPidMetadataEvidence(environment);
          if (
            pid.kind === "unreadable" ||
            (pid.kind === "read" &&
              !(await publishedHostProcessGoneAsync(pid.metadata)))
          )
            throw cliError({
              code: CLI_ERROR_CODES.HOST_BUSY,
              message:
                "Cannot restore a host installation while the host may still be running.",
              details: null,
              exitCode: 1,
            });
        },
      );
    }
    // Bind the hold before promotion so interruption cannot expose an
    // unheld replacement. The damaged directory is already out of the way.
    if (carryHold && candidate.installId) {
      await verifyMutationCapability();
      await setHeldHostVersion(
        environment,
        candidate.version,
        candidate.installId,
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
  if (policy === "preserve") return refuseInstallRecovery(environment);
  return { kind: unreadAside ? "unread" : "none-usable" };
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

type InspectedInstall =
  | {
      readonly state: "whole";
      readonly version: string;
      readonly installId: string | null;
    }
  | {
      readonly state: "damaged";
      readonly version: string | null;
      readonly installId?: string | null;
    }
  | { readonly state: "unread" };

// The reboot fast path and the locked recovery must agree about which
// files are needed, even when the recorded executable still matches.
export async function installIsIntact(
  environment: Environment,
): Promise<boolean> {
  const dir = hostInstallDir(environment);
  return (await inspectInstall(dir, dir, "newest-whole")).state === "whole";
}

/**
 * The install a directory holds, by its own `install.json`. The recorded path
 * always lies under `install/`, wherever the directory is now.
 */
async function inspectInstall(
  dir: string,
  installDir: string,
  policy: InstallRecoveryPolicy,
): Promise<InspectedInstall> {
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
    return {
      state: "damaged",
      version: record?.version ?? null,
      installId: record?.installId ?? null,
    };
  }
  const executable = relative(installDir, record.executablePath);
  if (executable.startsWith("..") || isAbsolute(executable)) {
    return {
      state: "damaged",
      version: record.version,
      installId: record.installId,
    };
  }
  const state = await executableState(
    join(dir, executable),
    record.executableSha256,
  );
  if (state === "whole") {
    try {
      if (
        await missingRuntimeFile(
          await requiredRuntimeFiles(join(dir, executable), record),
        )
      )
        return {
          state: "damaged",
          version: record.version,
          installId: record.installId,
        };
    } catch {
      return { state: "unread" };
    }
  }
  return state === "unread"
    ? { state }
    : { state, version: record.version, installId: record.installId };
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
