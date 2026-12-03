import { setTimeout as delay } from "node:timers/promises";
import { probeHostReachable } from "@traycer-clients/shared/host-client/host-activity-probe";
import {
  HostTeardownProcessEvidenceError,
  readHostTeardownProcesses,
  replaceUnreadableHostTeardownProcesses,
  retireHostTeardownProcesses,
  type HostTeardownProcess,
} from "@traycer-clients/shared/host-lifecycle";
import {
  verifyUpdateMutationCapability,
  type UpdateMutationCapability,
} from "@traycer-clients/shared/host-update";
import type { Environment } from "../runner/environment";
import { devDesktopSlotForEnvironment } from "../store/dev-desktop-slot";
import { hostHomeDir } from "../store/paths";
import { getPublishedProcessIdentityVerdict } from "../store/process-identity";
import {
  hostHolderRecordPathIn,
  readHostHolderEvidenceAt,
} from "./holder-record";
import {
  isValidLocalHostWebsocketUrl,
  readHostPidMetadataEvidence,
  samePublishedHostProcess,
  type HostPidMetadata,
} from "./pid-metadata";
import { observePublishedProcess } from "./published-process-exit";
import { withCliSupervisorRelaunchSegment } from "./update-contender";

/** Launch is independent of receipt I/O. Only a positive exit may retire a row. */
export async function retireExitedTeardownProcessesForStart(
  capability: UpdateMutationCapability,
  verify: () => Promise<void>,
): Promise<"readable" | "unreadable"> {
  try {
    const retained = await readHostTeardownProcesses(capability.hostHomeDir);
    const remaining: HostTeardownProcess[] = [];
    for (const process of retained) {
      if (
        (await observePublishedProcess(
          getPublishedProcessIdentityVerdict,
          process,
          () => undefined,
        )) !== "gone"
      ) {
        remaining.push(process);
      }
    }
    if (remaining.length < retained.length) {
      await retireHostTeardownProcesses(
        capability.hostHomeDir,
        retained,
        remaining,
        verify,
      );
    }
    return "readable";
  } catch (cause) {
    if (cause instanceof HostTeardownProcessEvidenceError) return "unreadable";
    throw cause;
  }
}

async function startedSlotHolder(
  environment: Environment,
  attemptId: string,
): Promise<HostPidMetadata | null> {
  const evidence = await readHostPidMetadataEvidence(environment);
  if (evidence.kind !== "read") return null;
  const host = evidence.metadata;
  const pooled =
    devDesktopSlotForEnvironment(environment, process.env) !== null;
  const slotLayer0 = pooled
    ? host.layer0Slot
    : (host.layer0Slot ?? host.layer0);
  if (
    slotLayer0?.status !== "acquired" ||
    slotLayer0.attemptId !== attemptId ||
    host.processStartIdentity === null ||
    !isValidLocalHostWebsocketUrl(host.websocketUrl)
  )
    return null;
  const slotHolder = await readHostHolderEvidenceAt(
    hostHolderRecordPathIn(hostHomeDir(environment)),
    environment,
  );
  if (
    slotHolder.kind !== "read" ||
    slotHolder.holder.pid !== host.pid ||
    slotHolder.holder.processStartIdentity !== host.processStartIdentity ||
    (await getPublishedProcessIdentityVerdict(
      host.pid,
      host.processStartIdentity,
    )) !== "current" ||
    !(await probeHostReachable(host.websocketUrl))
  )
    return null;
  return host;
}

/** Startup's spawn span ends before readiness. Reacquire its same authority for repair. */
export async function resetTeardownReceiptAfterStart(
  environment: Environment,
  attemptId: string,
  childEnded: () => boolean,
): Promise<void> {
  const deadline = performance.now() + 60_000;
  while (!childEnded() && performance.now() < deadline) {
    const started = await startedSlotHolder(environment, attemptId);
    const identity = started?.processStartIdentity;
    if (started !== null && identity !== null && identity !== undefined) {
      const options = {
        environment,
        reason: "host-start-teardown-evidence",
        waitMs: 5_000,
        pollIntervalMs: 50,
      };
      await withCliSupervisorRelaunchSegment(options, async (capability) => {
        const verify = async (): Promise<void> => {
          const current = await startedSlotHolder(environment, attemptId);
          if (
            childEnded() ||
            current === null ||
            !samePublishedHostProcess(started, current) ||
            (
              await verifyUpdateMutationCapability(
                capability,
                capability.hostHomeDir,
              )
            ).kind !== "live"
          ) {
            throw new Error("The newly started slot lock holder changed");
          }
        };
        await replaceUnreadableHostTeardownProcesses(
          capability.hostHomeDir,
          { pid: started.pid, startIdentity: identity },
          verify,
        );
      });
      return;
    }
    await delay(200, undefined, { ref: false });
  }
}
