import {
  publishHostStartAdoption as publishAtHome,
  consumeHostStartAdoption as consumeAtHome,
  readHostStartAdoptionNonce as readNonceAtHome,
  readHostRestartSuccessorNonce,
  type HostStartAdoptionConsumeResult,
  type PublishedHostStartAdoptionLease,
} from "@traycer-clients/shared/host-start-adoption";
import {
  acquireUpdateAttemptLock,
  probeAttemptHolder,
  type UpdateMutationCapability,
} from "@traycer-clients/shared/host-update";
import { isStopIntentWithin } from "@traycer/protocol/config/host-stop-intent";
import { SpawnAcknowledgementTimeoutError } from "@traycer-clients/shared/host-start-adoption/spawn-acknowledgement-error";
import { errorFromUnknown, type ILogger } from "../logger";
import type { Environment } from "../runner/environment";
import { serviceLabelFor, smAppServiceAgentLabelId } from "../service/label";
import { hostHomeDir } from "../store/paths";
import { getPublishedProcessIdentityVerdict } from "../store/process-identity";
import type { HostStartOrigin } from "./lifecycle-origin";
import { readHostPidMetadata } from "./pid-metadata";
import { attachCliSpawnAckEvidence } from "./spawn-ack-evidence";
import type { WithCliUpdateContenderOptions } from "./update-contender";
import { requireCliUpdateMutationCapability } from "./update-contender";
import { retireExitedTeardownProcessesForStart } from "./start-teardown-evidence";
import { readStopIntent, STOP_INTENT_STALE_MS } from "./stop-intent";
import { SUPERVISOR_ADMISSION_WAIT_MS } from "./update-budget";

export {
  __setBeforeHostStartAdoptionClaimHookForTest,
  __setBeforeHostStartAdoptionReadHookForTest,
  type HostStartAdoptionLease,
  type HostStartAdoptionGrant,
  type HostStartAdoptionConsumeResult,
  type HostStartAdoptionPublisher,
  type PublishedHostStartAdoptionLease,
} from "@traycer-clients/shared/host-start-adoption";

export async function publishHostStartAdoption(
  capability: UpdateMutationCapability,
  options: WithCliUpdateContenderOptions,
  serviceLabel: string,
  origin: HostStartOrigin,
): Promise<PublishedHostStartAdoptionLease> {
  const publishedAtMs = Date.now();
  await retireExitedTeardownProcessesForStart(capability, () =>
    requireCliUpdateMutationCapability(capability, options),
  );
  const lease = await publishAtHome(
    capability,
    options.hostHomeDir ?? hostHomeDir(options.environment),
    serviceLabel,
    origin,
  );
  return {
    get waitPauses() {
      return lease.waitPauses;
    },
    get hostSpawned() {
      return lease.hostSpawned === true;
    },
    // A timeout leaves this lease exactly as it was; the service's own records
    // are read into the same error for the tags its capture carries.
    waitForSpawn: async (): Promise<number | void> => {
      try {
        return await lease.waitForSpawn();
      } catch (error) {
        if (error instanceof SpawnAcknowledgementTimeoutError) {
          await attachCliSpawnAckEvidence(
            error,
            options.environment,
            publishedAtMs,
          );
        }
        throw error;
      }
    },
    cancel: () => lease.cancel(),
    withdraw: () => lease.withdraw(),
  };
}

export async function consumeHostStartAdoption(
  environment: Environment,
  serviceLabel: string | null,
  expectedNonce: string | null,
): Promise<HostStartAdoptionConsumeResult> {
  return consumeAtHome(hostHomeDir(environment), serviceLabel, expectedNonce);
}

/** For `host start --find-adoption-nonce`. A failed read starts the host
 * without a nonce, as the service wrapper does when its own question fails. */
export async function findHostStartAdoptionNonce(
  environment: Environment,
  serviceLabel: string,
  logger: ILogger,
): Promise<string | null> {
  try {
    return await readHostStartAdoptionNonce(environment, serviceLabel);
  } catch (error) {
    logger.warn("Could not read the host start adoption nonce", {
      errorName: errorFromUnknown(error).name,
      errorMessage: errorFromUnknown(error).message,
    });
    return null;
  }
}

/**
 * The nonce a live publisher is offering this service label right now. Unlike
 * {@link readHostStartAdoptionNonce} it never waits for an update's grant, so
 * a supervisor can ask it from inside its own admission.
 */
export function readOfferedHostStartAdoptionNonce(
  environment: Environment,
  serviceLabel: string,
): Promise<string | null> {
  return readNonceAtHome(hostHomeDir(environment), serviceLabel);
}

export async function readHostStartAdoptionNonce(
  environment: Environment,
  serviceLabel: string,
): Promise<string | null> {
  const home = hostHomeDir(environment);
  const ready = await readNonceAtHome(home, serviceLabel);
  if (ready !== null) return ready;

  const slotLabel = serviceLabelFor(environment);
  if (
    serviceLabel !== slotLabel.id &&
    serviceLabel !== smAppServiceAgentLabelId(slotLabel)
  ) {
    return null;
  }
  const owner = await probeAttemptHolder({
    hostHomeDir: home,
    nowMs: Date.now(),
    cacheTtlMs: 0,
  });
  if (
    owner.kind !== "holder-live" ||
    owner.holder.token === null ||
    (owner.holder.reason !== "host-update" &&
      owner.holder.reason !== "host-apply")
  ) {
    return null;
  }
  const ownerToken = owner.holder.token;
  const intent = await readStopIntent(environment);
  const sameRestartWriter =
    intent?.reason === "restart" &&
    intent.requestedByPid === owner.holder.pid &&
    isStopIntentWithin(intent, Date.now(), STOP_INTENT_STALE_MS);
  if (!sameRestartWriter && !(await publishedPredecessorExited(environment))) {
    return null;
  }

  // The manager can start this wrapper before the updater reaches its explicit
  // start edge. Wait for that holder's existing grant instead of executing
  // host start without a nonce and waiting for the holder to release the lock.
  // The updater publishes before asking the manager to start or waiting for
  // acknowledgement. It never waits for this wrapper before publishing.
  let nonce: string | null = null;
  const admission = await acquireUpdateAttemptLock({
    hostHomeDir: home,
    reason: "host-start",
    waitMs: SUPERVISOR_ADMISSION_WAIT_MS,
    pollIntervalMs: 50,
    stopWaiting: async (holder) => {
      if (holder?.token !== ownerToken) return true;
      nonce = await readHostRestartSuccessorNonce(
        home,
        serviceLabel,
        ownerToken,
      );
      return nonce !== null;
    },
  });
  if (admission.kind === "acquired") await admission.handle.release();
  return nonce;
}

async function publishedPredecessorExited(
  environment: Environment,
): Promise<boolean> {
  // A strict start-only update can also find the published host already gone
  // before its shutdown claim. Its successor has no restart intent to read.
  const host = await readHostPidMetadata(environment);
  if (host === null || host.processStartIdentity === null) return false;
  const identity = await getPublishedProcessIdentityVerdict(
    host.pid,
    host.processStartIdentity,
  );
  return identity === "dead" || identity === "mismatch";
}
