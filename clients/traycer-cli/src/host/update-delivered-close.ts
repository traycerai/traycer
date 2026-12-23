import { readUpdateAttemptRecord } from "@traycer-clients/shared/host-update";
import { currentInstallPlatform } from "../installer/install";
import type { Environment } from "../runner/environment";
import { hostHomeDir } from "../store/paths";
import {
  NO_UPDATE_EXECUTOR_FAULTS,
  runLocalAttemptExecutorSegment,
} from "./update-executor";

/**
 * An update already delivered - its target installed and running for this
 * home - whose executor never wrote the ending, concluded before a download
 * admits. It is the close a no-op `host update` makes
 * (`releaseAfterClosingStaleAttempt`), a `defer` that can start nothing,
 * narrowed to `delivered-only`: of the conclusions recovery can reach, only
 * `complete` is written, on the evidence fenced with that write. Every other
 * active record - an activation still owed, which may be a live executor
 * between its spans, or evidence that is missing or contradicts the record -
 * is left byte-identical, and the download yields to it as before. A live
 * holder answers busy, as it does to the download itself.
 */
export async function concludeDeliveredInterruptedAttempt(
  environment: Environment,
): Promise<void> {
  const record = await readUpdateAttemptRecord(hostHomeDir(environment));
  if (record.kind !== "valid" || record.value.execution !== "active") return;
  await runLocalAttemptExecutorSegment(
    {
      platform: currentInstallPlatform(),
      contender: {
        environment,
        reason: "host-download",
        waitMs: 30_000,
        pollIntervalMs: 100,
      },
      request: async () => ({
        kind: "release",
        reason: "nothing-to-do",
        boundAttemptId: null,
        boundIdentity: null,
      }),
      recoveredActivation: "park",
      afterRecovery: "report",
      recoveryConclusions: "delivered-only",
      nowIso: () => new Date().toISOString(),
      faults: NO_UPDATE_EXECUTOR_FAULTS,
    },
    async () => undefined,
    () => {
      throw new Error("a release selection never reaches execution");
    },
  );
}
