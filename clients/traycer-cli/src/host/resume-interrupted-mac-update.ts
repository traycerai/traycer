import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import type { HostUpdateAttemptRecord } from "@traycer-clients/shared/host-update";
import { encodeInstallGeneration } from "@traycer-clients/shared/host-version/install-generation";
import { probeHostReady } from "@traycer-clients/shared/host-client/host-activity-probe";
import type { Environment } from "../runner/environment";
import { serviceLabelFor, smAppServiceAgentLabelId } from "../service/label";
import { hostHomeDir } from "../store/paths";
import { isStopIntentFresh, readStopIntent } from "./stop-intent";
import {
  readUpdateProgressMarker,
  updateProgressRecordHasLiveWriter,
} from "./update-progress-marker";
import { observeAttemptRecoveryEvidence } from "./update-recovery-evidence";
import {
  defaultSupervisorRelaunchWaitDeps,
  waitForSupervisorRelaunch,
} from "./service-supervisor-relaunch";
import {
  readHostPidMetadata,
  isValidLocalHostWebsocketUrl,
} from "./pid-metadata";

export async function interruptedMacUpdateCommand(
  environment: Environment,
  serviceLabel: string,
  record: HostUpdateAttemptRecord,
): Promise<readonly string[] | null> {
  if (
    serviceLabel !== smAppServiceAgentLabelId(serviceLabelFor(environment)) ||
    record.execution !== "active"
  )
    return null;
  const [intent, marker] = await Promise.all([
    readStopIntent(environment),
    readUpdateProgressMarker(environment),
  ]);
  if (
    intent?.reason !== "restart" ||
    !isStopIntentFresh(intent, Date.now()) ||
    Date.parse(record.startedAt) > Date.parse(intent.requestedAt) ||
    marker?.state !== "updating" ||
    marker.targetVersion !== record.targetVersion ||
    !marker.writerId?.startsWith(`${intent.requestedByPid}-`) ||
    updateProgressRecordHasLiveWriter(marker)
  )
    return null;
  return [
    "host",
    "update",
    "--release",
    record.targetVersion,
    "--intent",
    "continue",
    "--expect-attempt",
    record.attemptId,
    "--expect-generation",
    String(record.generation),
    "--expect-sequence",
    String(record.sequence),
  ];
}

// Called under the supervisor's attempt lock. A dead writer may have left
// either side of the rename visible. Only start complete, attested bytes.
export async function canStartInterruptedMacUpdate(
  environment: Environment,
  record: HostUpdateAttemptRecord,
): Promise<boolean> {
  const { evidence, installIdentity, stageFingerprint } =
    await observeAttemptRecoveryEvidence(
      environment,
      hostHomeDir(environment),
      "identity-required",
    );
  if (
    evidence.running.kind !== "absent" ||
    evidence.installed.kind !== "verified" ||
    installIdentity === null
  )
    return false;
  if (evidence.installed.version === record.targetVersion) return true;
  return (
    record.claim !== undefined &&
    encodeInstallGeneration(installIdentity) ===
      record.claim.installGeneration &&
    evidence.staged.kind === "verified" &&
    evidence.staged.version === record.targetVersion &&
    (record.claim.stageFingerprint === null ||
      record.claim.stageFingerprint === stageFingerprint)
  );
}

// After the spawn lock is released, wait for this child before dispatching.
// A bound continue runs the normal busy check and verifies the target again
// under its own lock. The updater must survive its supervisor's restart.
export async function continueMacUpdateAfterStart(
  environment: Environment,
  serviceLabel: string,
  record: HostUpdateAttemptRecord,
  child: ChildProcess,
  stopRequested: () => Promise<boolean>,
): Promise<void> {
  const ready = await waitForSupervisorRelaunch(environment, {
    ...defaultSupervisorRelaunchWaitDeps,
    observe: async (remainingMs) => {
      if (child.exitCode !== null || child.signalCode !== null)
        return "supervisor-gone";
      const host = await readHostPidMetadata(environment);
      return host !== null &&
        host.pid === child.pid &&
        isValidLocalHostWebsocketUrl(host.websocketUrl) &&
        (await probeHostReady(host.websocketUrl, remainingMs))
        ? "host-ready"
        : null;
    },
  });
  if (ready.kind !== "host-ready") return;
  const argv = await interruptedMacUpdateCommand(
    environment,
    serviceLabel,
    record,
  );
  if (
    argv === null ||
    (await stopRequested()) ||
    child.exitCode !== null ||
    child.signalCode !== null
  )
    return;
  const updater = spawn(process.execPath, argv, {
    detached: true,
    stdio: "ignore",
  });
  await new Promise<void>((resolve, reject) => {
    updater.once("error", reject);
    updater.once("spawn", resolve);
  });
  updater.unref();
}
