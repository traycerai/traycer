import { readFile } from "node:fs/promises";
import type { HostUpdateAttemptIdentity } from "@traycer-clients/shared/host-update";
import type { HostActivationDeferTarget } from "@traycer-clients/shared/platform/runner-host";
import {
  decodeBooleanSentinel,
  DESKTOP_HOST_REMOVAL_STATE_PATH_ENV,
} from "@traycer-clients/shared/host-lifecycle";
import { hostStatusSupportsIdleActivation } from "@traycer/protocol/framework/host-update-idle-capability";
import { resolveHostAuth } from "../internal/host-auth";
import {
  callHostUpdateRpcAtEndpoint,
  PLAIN_DISPATCH,
  resolveEndpoint,
} from "../internal/host-rpc";
import {
  DesktopActivationHostChangedError,
  runHostUpdate,
  type HostUpdateRunArgs,
} from "./update-run";
import {
  publishedHostProcessGoneAsync,
  readHostPidMetadata,
  readHostPidMetadataEvidence,
  samePublishedHostProcess,
  type HostPidMetadata,
} from "./pid-metadata";
import { getPublishedProcessIdentityVerdict } from "../store/process-identity";
import { isHostBelowCompatibilityFloor } from "./compat-recovery";
import { ReleasedHostShutdownIdentityError } from "../service/platforms/desktop-agent-shutdown";
import { withStopTargetGuard } from "../service/stop-target";
import type { Environment } from "../runner/environment";
import { CLI_ERROR_CODES, CliError, isErrnoException } from "../runner/errors";
import type { CommandContext } from "../runner/runner";

async function readIdleActivationHost(
  environment: Environment,
  requireCooperativeStop: boolean,
): Promise<HostPidMetadata | null> {
  const initial = await readHostPidMetadata(environment);
  if (initial === null) return null;
  if (
    requireCooperativeStop &&
    initial.processStartIdentity === null &&
    isHostBelowCompatibilityFloor(initial.version) &&
    !(await publishedHostProcessGoneAsync(initial))
  ) {
    throw new ReleasedHostShutdownIdentityError();
  }
  try {
    if (requireCooperativeStop) {
      if (initial.processStartIdentity === null) return null;
      const verdict = await getPublishedProcessIdentityVerdict(
        initial.pid,
        initial.processStartIdentity,
      );
      // The strict actuator can request a start if this exact publication
      // still names a dead process. A missing or unconfirmed one must wait.
      if (verdict === "dead" || verdict === "mismatch") return initial;
      if (verdict !== "current") return null;
    }
    const auth = await resolveHostAuth("optional");
    if (auth === null) return null;
    const endpoint = await resolveEndpoint();
    if (
      initial.hostId !== endpoint.hostId ||
      initial.websocketUrl !== endpoint.websocketUrl
    )
      return null;
    const status = await callHostUpdateRpcAtEndpoint(
      "host.status",
      {},
      endpoint,
      {
        auth,
        dispatch: {
          ...PLAIN_DISPATCH,
          failFast: true,
          responseTimeoutMs: 5_000,
        },
      },
    );
    if (
      status.updatesExternallyManaged === true ||
      (!requireCooperativeStop && !hostStatusSupportsIdleActivation(status))
    )
      return null;
    return initial;
  } catch {
    return null;
  }
}

export type DesktopActivationHandoffOutcome =
  | { readonly outcome: "unsupported" | "removed-by-user" }
  | { readonly outcome: "activated"; readonly previousPid: number }
  | { readonly outcome: "nothing-to-do"; readonly targetRunning: boolean }
  | {
      readonly outcome: "armed";
      readonly target: Extract<
        HostActivationDeferTarget,
        { readonly kind: "host" }
      >;
    };

export async function submitDesktopActivationHandoff(
  ctx: CommandContext,
  version: string,
  installGeneration: string,
  requireCooperativeStop: boolean,
): Promise<DesktopActivationHandoffOutcome> {
  const removalPath = process.env[DESKTOP_HOST_REMOVAL_STATE_PATH_ENV];
  let removed = false;
  const removalObserved = async (): Promise<boolean> => {
    if (removed || removalPath === undefined) return removed;
    try {
      const text = await readFile(removalPath, "utf8");
      const state = decodeBooleanSentinel(
        { kind: "bytes", text },
        "removedByUser",
      );
      removed = state.kind === "observed" && state.value;
    } catch (err) {
      if (!isErrnoException(err) || err.code !== "ENOENT") throw err;
    }
    return removed;
  };
  if (await removalObserved()) return { outcome: "removed-by-user" };
  const { environment } = ctx.runtime;
  const host =
    process.platform === "darwin"
      ? await readIdleActivationHost(environment, requireCooperativeStop)
      : null;
  if (await removalObserved()) return { outcome: "removed-by-user" };
  if (host === null) return { outcome: "unsupported" };

  const hostCurrent = async (allowAbsent: boolean): Promise<boolean> => {
    if (await removalObserved()) return false;
    const current = await readHostPidMetadataEvidence(environment);
    return (
      (current.kind === "read" &&
        samePublishedHostProcess(host, current.metadata)) ||
      (allowAbsent && current.kind === "absent")
    );
  };
  const accepted: { identity: HostUpdateAttemptIdentity | null } = {
    identity: null,
  };
  const args: HostUpdateRunArgs = {
    environment,
    logger: ctx.runtime.logger,
    onProgress: (info) => ctx.progress(info),
    onUpdateLockWait: (notice) => ctx.output.humanRequired(notice),
    lockWaitMs: null,
    versionRequest: version,
    desktopActivation: {
      installGeneration,
      hostCurrent: () => hostCurrent(false),
      onParked: (identity) => {
        accepted.identity = identity;
      },
    },
    allowDowngrade: false,
    force: false,
    acceptStoreFormatLoss: false,
    ackNonce: null,
    intent: null,
    expectAttempt: null,
    expectGeneration: null,
    expectSequence: null,
    registryClient: null,
    verifyBudgetMs: null,
    verifyPollIntervalMs: null,
  };
  try {
    const result = await withStopTargetGuard(
      async (progress) => {
        // Only the relaunch may proceed when this stop retired the old pid.
        if (!(await hostCurrent(progress === "stop-ran"))) {
          throw new DesktopActivationHostChangedError();
        }
      },
      () => runHostUpdate(args, {}),
    );
    if (result.releasedReason !== "activation-already-parked") {
      if (result.legacy.serviceLifecycle.postSwapAction !== "none") {
        return { outcome: "activated", previousPid: host.pid };
      }
      return {
        outcome: "nothing-to-do",
        targetRunning:
          result.runningVersion === version ||
          (result.releasedReason === null &&
            result.foreignRuntimeVersion === null),
      };
    }
  } catch (err) {
    if (err instanceof DesktopActivationHostChangedError) {
      return (await removalObserved())
        ? { outcome: "removed-by-user" }
        : { outcome: "nothing-to-do", targetRunning: false };
    }
    if (
      !(err instanceof CliError) ||
      err.code !== CLI_ERROR_CODES.HOST_BUSY ||
      accepted.identity === null
    ) {
      throw err;
    }
  }
  if (accepted.identity === null)
    return { outcome: "nothing-to-do", targetRunning: false };
  return {
    outcome: "armed",
    target: { kind: "host", ...accepted.identity, installGeneration },
  };
}
