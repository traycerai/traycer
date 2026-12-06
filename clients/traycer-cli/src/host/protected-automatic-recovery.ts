import {
  readUpdateAttemptRecord,
  supervisorRelaunchInstalledIdentityOf,
} from "@traycer-clients/shared/host-update";
import {
  installedDescriptorEvidencePresence,
  checkDescriptorEvidence,
} from "../registry/descriptor-eligibility";
import { readHostStagedRecordAt } from "../manifest/host-staged";
import { readHostInstallRecord } from "../manifest/host-install";
import { currentHostPlatformKey } from "../registry/platform-key";
import { hostHomeDir, hostInstallDir } from "../store/paths";
import { hashFileSha256 } from "../installer/sha256";
import {
  currentInstallArch,
  currentInstallPlatform,
} from "../installer/platform";
import { CLI_ERROR_CODES, cliError } from "../runner/errors";
import type { Environment } from "../runner/environment";
import type { CliLockHandle } from "../store/cli-lock";

type ProtectedInstallAdmission = {
  readonly kind: "verified-install" | "ordinary-recovery";
  readonly installGeneration: string;
};

const admittedByLock = new WeakMap<CliLockHandle, ProtectedInstallAdmission>();

// A cached decision belongs only to this acquisition and exact generation.
export async function readProtectedRecoveryForLock(
  environment: Environment,
  lock: CliLockHandle,
): Promise<ProtectedInstallAdmission | null | undefined> {
  const cached = admittedByLock.get(lock);
  if (cached === undefined) return undefined;
  const installed = await readHostInstallRecord(environment);
  const identity =
    installed === null
      ? null
      : supervisorRelaunchInstalledIdentityOf(installed);
  return identity?.installGeneration === cached.installGeneration
    ? cached
    : null;
}

export async function assertProtectedRecoveryForLock(
  environment: Environment,
  allowAbsentInstall: boolean,
  lock: CliLockHandle,
): Promise<ProtectedInstallAdmission | null> {
  admittedByLock.delete(lock);
  const admission = await assertProtectedAutomaticRecovery(
    environment,
    allowAbsentInstall,
  );
  if (admission !== null) admittedByLock.set(lock, admission);
  return admission;
}

export async function readProtectedInstallAdmission(
  environment: Environment,
): Promise<ProtectedInstallAdmission | null> {
  const installed = await readHostInstallRecord(environment);
  const identity =
    installed === null
      ? null
      : supervisorRelaunchInstalledIdentityOf(installed);
  let provenanceAllowed = false;
  let verified = false;
  if (installed !== null) {
    const installDir = hostInstallDir(environment);
    const presence = await installedDescriptorEvidencePresence(installDir);
    if (presence === "absent") provenanceAllowed = true;
    if (presence === "present") {
      const staged = await readHostStagedRecordAt(installDir);
      if (
        staged !== null &&
        staged.stageId !== null &&
        staged.source.kind === "registry" &&
        staged.archiveSha256 !== null &&
        staged.executableSha256 !== null &&
        installed.archiveSha256 !== null &&
        installed.executableSha256 !== null &&
        staged.version === installed.version &&
        staged.platform === installed.platform &&
        staged.arch === installed.arch &&
        installed.platform === currentInstallPlatform() &&
        installed.arch === currentInstallArch() &&
        staged.archiveSha256 === installed.archiveSha256 &&
        staged.sizeBytes === installed.sizeBytes &&
        staged.executableSha256 === installed.executableSha256
      ) {
        try {
          provenanceAllowed =
            (await checkDescriptorEvidence(installDir, staged.stageId, {
              version: installed.version,
              platformKey: currentHostPlatformKey(),
              sha256: installed.archiveSha256,
              sizeBytes: installed.sizeBytes,
            })) &&
            (await hashFileSha256(installed.executablePath, null)) ===
              installed.executableSha256;
          verified = provenanceAllowed;
        } catch {
          provenanceAllowed = false;
        }
      }
    }
  }
  if (identity === null || !provenanceAllowed) return null;
  return {
    kind: verified ? "verified-install" : "ordinary-recovery",
    installGeneration: identity.installGeneration,
  };
}

// Caller holds the canonical attempt lock and the CLI mutation lock.
export async function assertProtectedAutomaticRecovery(
  environment: Environment,
  allowAbsentInstall: boolean,
): Promise<ProtectedInstallAdmission | null> {
  const attempt = await readUpdateAttemptRecord(hostHomeDir(environment));
  const installed = await readHostInstallRecord(environment);
  const identity =
    installed === null
      ? null
      : supervisorRelaunchInstalledIdentityOf(installed);
  const admission =
    installed === null
      ? null
      : await readProtectedInstallAdmission(environment);
  const provenanceAllowed = admission !== null;
  const terminalWithoutDebt =
    attempt.kind === "valid" &&
    attempt.value.execution === "terminal" &&
    (attempt.value.phase === "complete" ||
      (identity !== null &&
        attempt.value.targetVersion !== identity.installedVersion &&
        attempt.value.claim?.installGeneration !== identity.installGeneration));
  let allowed =
    (attempt.kind === "absent" || terminalWithoutDebt) &&
    ((identity !== null && provenanceAllowed) ||
      (allowAbsentInstall && installed === null));
  if (attempt.kind === "valid" && attempt.value.execution !== "terminal") {
    const record = attempt.value;
    const prePlacement =
      record.phase === "waiting-for-work" ||
      record.phase === "downloading" ||
      (record.phase === "preparing" && record.continuation !== "activate");
    allowed =
      prePlacement &&
      provenanceAllowed &&
      record.claim !== undefined &&
      identity !== null &&
      record.claim.installedVersion === identity.installedVersion &&
      record.claim.installGeneration === identity.installGeneration;
  }
  if (!allowed)
    throw cliError({
      code: CLI_ERROR_CODES.HOST_UPDATE_ATTEMPT_ACTIVE,
      message:
        "automatic recovery is deferred until the update can be verified",
      details: { reason: "protected-recovery" },
      exitCode: 75,
    });
  return admission;
}
