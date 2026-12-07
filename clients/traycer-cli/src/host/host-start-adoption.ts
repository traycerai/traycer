import {
  assertProtectedAutomaticRecovery,
  readProtectedInstallAdmission,
  readProtectedRecoveryForLock,
} from "./protected-automatic-recovery";
import {
  publishHostStartAdoption as publishAtHome,
  publishProtectedHostStartAdoption as publishProtectedAtHome,
  consumeHostStartAdoption as consumeAtHome,
  readHostStartAdoptionNonce as readNonceAtHome,
  type HostStartAdoptionLease,
  type HostStartAdoptionConsumeResult,
} from "@traycer-clients/shared/host-start-adoption";
import type { UpdateMutationCapability } from "@traycer-clients/shared/host-update";
import { readOwnedLockToken } from "@traycer-clients/shared/host-lock/cross-process-lock";
import type { Environment } from "../runner/environment";
import { cliLockPath, hostHomeDir } from "../store/paths";
import type { HostStartOrigin } from "./lifecycle-origin";
import {
  currentProtectedCliMutationLock,
  type WithCliUpdateContenderOptions,
} from "./update-contender";

export {
  __setBeforeHostStartAdoptionClaimHookForTest,
  __setBeforeHostStartAdoptionReadHookForTest,
  type HostStartAdoptionLease,
  type HostStartAdoptionGrant,
  type HostStartAdoptionConsumeResult,
  type HostStartAdoptionPublisher,
} from "@traycer-clients/shared/host-start-adoption";

export async function requireProtectedStartInnerLock(
  capability: UpdateMutationCapability,
  options: WithCliUpdateContenderOptions,
): Promise<void> {
  if (
    options.admission !== "protected-stage-maintenance" &&
    options.admission !== "protected-recovery-maintenance"
  )
    return;
  const innerLock = currentProtectedCliMutationLock(capability);
  if (
    innerLock === null ||
    (await readOwnedLockToken(innerLock, cliLockPath(options.environment))) ===
      null
  )
    throw new Error("protected host-start inner lock was lost");
}

export async function publishHostStartAdoption(
  capability: UpdateMutationCapability,
  options: WithCliUpdateContenderOptions,
  serviceLabel: string,
  origin: HostStartOrigin,
): Promise<HostStartAdoptionLease> {
  if (
    options.admission === "protected-stage-maintenance" ||
    options.admission === "protected-recovery-maintenance"
  ) {
    const innerLock = currentProtectedCliMutationLock(capability);
    if (innerLock === null)
      throw new Error("protected host-start inner lock is unavailable");
    const cached =
      options.admission === "protected-recovery-maintenance"
        ? await readProtectedRecoveryForLock(options.environment, innerLock)
        : undefined;
    const proof =
      options.admission === "protected-recovery-maintenance"
        ? cached === undefined
          ? await assertProtectedAutomaticRecovery(options.environment, false)
          : cached
        : await readProtectedInstallAdmission(options.environment);
    if (
      proof === null ||
      (options.admission === "protected-stage-maintenance" &&
        proof.kind !== "verified-install")
    )
      throw new Error("protected host-start admission is unavailable");
    return publishProtectedAtHome(
      capability,
      options.hostHomeDir ?? hostHomeDir(options.environment),
      serviceLabel,
      origin,
      proof,
      innerLock,
      cliLockPath(options.environment),
    );
  }
  return publishAtHome(
    capability,
    options.hostHomeDir ?? hostHomeDir(options.environment),
    serviceLabel,
    origin,
  );
}

export async function consumeHostStartAdoption(
  environment: Environment,
  serviceLabel: string | null,
  expectedNonce: string | null,
): Promise<HostStartAdoptionConsumeResult> {
  return consumeAtHome(hostHomeDir(environment), serviceLabel, expectedNonce);
}

export async function readHostStartAdoptionNonce(
  environment: Environment,
  serviceLabel: string,
): Promise<string | null> {
  return readNonceAtHome(hostHomeDir(environment), serviceLabel);
}
