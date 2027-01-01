import { updateRefused } from "./update-refusal";
import type { RestartTargetHost } from "@traycer-clients/shared/host-lock/restart-target";
import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import {
  HostMethodVersionUnsatisfiedError,
  type RequestOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  earlierRefusalOf,
  finalRefusalOf,
} from "@traycer-clients/shared/host-transport/retrying-messenger";
import { isTargetAnswer } from "@traycer/protocol/host-transport/remote/rpc-types";
import { randomUUID } from "node:crypto";
import type { BeforeCooperativeCommit } from "../index";
import {
  SHUTDOWN_FORCE_EXIT_MS,
  STOP_EXIT_GRACE_MARGIN_MS,
} from "@traycer/protocol/host/lifecycle-constants";
import {
  SHUTDOWN_CLAIM_MAX_TTL_MS,
  type ShutdownClaimIntent,
} from "@traycer/protocol/host/lifecycle/schemas";
import {
  isValidLocalHostWebsocketUrl,
  publishedHostProcessGoneAsync,
  readHostPidMetadata,
  readHostPidMetadataEvidence,
  samePublishedHostProcess,
  removeHostPidMetadata,
  type HostPidMetadata,
} from "../../host/pid-metadata";
import { isHostBelowCompatibilityFloor } from "../../host/compat-recovery";
import {
  isWindowsHostStopWorker,
  retryWindowsHostStopClaim,
} from "../../host/windows-host-stop-handoff";
import { isProcessAlive } from "../../store/cli-lock";
import {
  getPublishedProcessIdentityVerdict,
  verifyProcessIdentityAsync,
} from "../../store/process-identity";
import { createCliLogger, type ILogger } from "../../logger";
import { reportBoundedWait } from "../../runner/bounded-wait-progress";
import type { Environment } from "../../runner/environment";
import { CLI_ERROR_CODES, CliError, cliError } from "../../runner/errors";
import type { HostTeardownProcess } from "@traycer-clients/shared/host-lifecycle";
import { waitForPublishedProcessExit } from "../../host/published-process-exit";
import { noteStopTargetProgress } from "../stop-target";
import {
  guardedHostStop,
  GUARDED_HOST_STOP_CAPABILITY,
} from "../guarded-host-stop";
import {
  isServiceMutationAuthorityError,
  verifyServiceMutationAuthority,
  verifyServiceStopTarget,
} from "../mutation-authority";

// Cooperative shutdown of a Desktop-managed host, through the host's own
// lifecycle-claim RPCs instead of launchd. Who registered the OS service is
// irrelevant here by design: we ask the RUNNING HOST to stand down
// (claim -> commit -> wait for real exit), which protects in-flight work
// (a busy host denies the claim) and mutates no registration the CLI does
// not own. This is what turns "Traycer Desktop owns host registration" from
// a refusal into a routing decision.
//
// Windows asks through the same claim before every stop that is not forced
// (`askHostToStandDown` in `windows.ts`): there is no signal a Windows stop
// could send instead, so the claim is the only way its host's graceful close
// runs at all.

export type CooperativeShutdownOutcome =
  // The addressed process exited after the granted claim was sent for commit.
  | { readonly kind: "stopped" }
  // PROVEN absent: pid metadata was read and the process it names is gone.
  | { readonly kind: "no-host" }
  // Pid metadata could not be read at all - absent, unreadable, or
  // malformed. This is NOT proof that no host is running, and conflating
  // the two is how a host that is still booting (loaded agent, endpoint not
  // published yet) gets reported as successfully stopped: `host stop`
  // returns success while it keeps serving, and an install swaps bytes
  // underneath it. Callers pick the safe direction for their operation
  // rather than inheriting a guess.
  | { readonly kind: "no-metadata" }
  // The host denied the claim: it has work in progress. Callers must
  // surface this rather than escalate - a denied claim is retryable, a
  // killed working host is not.
  | { readonly kind: "busy" }
  // Commit acknowledged but the process outlived the shutdown grace plus
  // the host's own force-exit watchdog.
  | { readonly kind: "hung"; readonly pid: number }
  // The claim path could not run at all (RPC dial/auth failure, invalid
  // endpoint, or a commit denial after expiry). The live process may or
  // may not be serving; callers choose the escalation appropriate to
  // their operation.
  | { readonly kind: "unreachable"; readonly cause: string };

// The host refused the update's claim: the staged build failed its check, or
// the host could not check it now. Unlike `busy`, waiting for work to finish
// clears neither, so the update ends here instead of waiting on the host.
// Only the update's claim carries the cause the host refuses this way; a
// denial of either literal without the update cause is read as busy.
export type UpdateRefusedOutcome = {
  readonly kind: "update-refused";
  readonly denied: "update-unverified" | "update-unchecked";
};

type StrictCooperativeShutdownOutcome =
  | CooperativeShutdownOutcome
  | UpdateRefusedOutcome;

const EXIT_POLL_MS = 150;
// The host SIGTERMs itself on commit and force-exits after
// SHUTDOWN_FORCE_EXIT_MS; the margin mirrors macOS `stopService`.
const EXIT_TIMEOUT_MS = SHUTDOWN_FORCE_EXIT_MS + STOP_EXIT_GRACE_MARGIN_MS;
// The claim must outlive the whole exit wait or the host could expire it
// mid-shutdown; comfortably under the schema's hard ceiling.
const CLAIM_TTL_MS = Math.min(
  EXIT_TIMEOUT_MS + 30_000,
  SHUTDOWN_CLAIM_MAX_TTL_MS,
);

/** Force may finish teardown after its original publisher has removed pid.json. */
export async function forceStopExactTeardownProcess(
  processEvidence: HostTeardownProcess,
  verify: () => Promise<void>,
): Promise<boolean> {
  if (processEvidence.pid === process.pid) return false;
  for (const signal of ["SIGTERM", "SIGKILL"] as const) {
    await verify();
    const verdict = await getPublishedProcessIdentityVerdict(
      processEvidence.pid,
      processEvidence.startIdentity,
    );
    if (verdict === "dead" || verdict === "mismatch") return true;
    if (verdict !== "current") return false;
    signalPid(processEvidence.pid, signal);
    const exited = await waitForPublishedProcessExit(
      getPublishedProcessIdentityVerdict,
      processEvidence,
      () => reportBoundedWait("waiting for an earlier host stop to finish"),
      () => undefined,
    );
    if (exited === "gone") return true;
  }
  return false;
}

/**
 * `intent` tells the host what happens AFTER it exits, which is the one thing
 * it cannot see for itself: a cooperative stop and the stop half of a restart
 * are byte-identical from inside the process. A host told `"restart"`
 * publishes a restart tombstone to every attached client so a deliberate
 * bounce does not read as death in every window on every machine (D5/M1);
 * one told `"shutdown"` behaves exactly as it always has.
 *
 * Required rather than derived from `operation`: that string is a free-form
 * diagnostic label carried in `transitionId`, and making a debugging
 * affordance load-bearing is how it silently stops being true.
 */
export async function requestCooperativeShutdown(
  environment: Environment,
  operation: string,
  intent: ShutdownClaimIntent,
): Promise<CooperativeShutdownOutcome> {
  const outcome = await claimAndCommitShutdown(
    environment,
    operation,
    intent,
    null,
    false,
    undefined,
    undefined,
    undefined,
  );
  const gate = guardedHostStop();
  if (outcome.kind === "commit-denied" && gate !== undefined) {
    throw gate.refuse();
  }
  // Existing registration and supervisor teardown keep their recovery policy.
  if (outcome.kind === "commit-denied") {
    return { kind: "unreachable", cause: "commit denied (expired-or-unknown)" };
  }
  return outcome;
}

/**
 * {@link requestCooperativeShutdown} with `StopServiceOptions.onHostAddressed`:
 * fired from THIS function's own liveness read, once it knows a live host is
 * about to be claimed and before any RPC - so it fires for `stopped`, `busy`,
 * `unreachable` and `hung` alike, and never for `no-metadata` or `no-host`.
 * The read the report comes from is the read the claim acts on; a separate
 * read taken earlier by a caller would miss a host that publishes in between.
 */
export function requestCooperativeShutdownReporting(
  environment: Environment,
  operation: string,
  intent: ShutdownClaimIntent,
  onHostAddressed: (() => void) | null,
): Promise<CooperativeShutdownOutcome> {
  return requestCooperativeShutdownReportingWithCause(
    environment,
    operation,
    intent,
    onHostAddressed,
  );
}

export async function requestCooperativeShutdownReportingWithCause(
  environment: Environment,
  operation: string,
  purpose: ShutdownClaimIntent | "update",
  onHostAddressed: (() => void) | null,
): Promise<CooperativeShutdownOutcome> {
  const outcome = await claimAndCommitShutdown(
    environment,
    operation,
    purpose === "update" ? "restart" : purpose,
    onHostAddressed,
    false,
    undefined,
    undefined,
    purpose === "update" ? "update" : undefined,
  );
  if (outcome.kind === "commit-denied") {
    throw cliError({
      code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
      message: "The host's shutdown claim expired. Retry the command.",
      details: null,
      exitCode: 1,
    });
  }
  if (outcome.kind === "update-refused") throw updateRefused(outcome);
  return outcome;
}

// A granted claim's commit. `update-refused` is a claim answer, never a commit result.
type ShutdownCommitOutcome =
  | CooperativeShutdownOutcome
  | { readonly kind: "commit-denied" };

export class ReleasedHostShutdownIdentityError extends CliError {
  constructor() {
    super({
      code: CLI_ERROR_CODES.SERVICE_CONTROL_FAILED,
      message:
        "The running host's process identity could not be verified. Let its work finish, stop it from its terminal or service manager, then retry the update.",
      details: null,
      exitCode: 1,
    });
  }
}

export const REMOVAL_REQUIREMENT = {
  method: "lifecycle.claimShutdown",
  version: { major: 1, minor: 4 },
} as const;

export async function requestRemovalShutdown(
  environment: Environment,
  expectedHost: RestartTargetHost,
  beforeCommit: BeforeCooperativeCommit,
): Promise<CooperativeShutdownOutcome> {
  const result = await claimAndCommitShutdown(
    environment,
    "uninstall",
    "shutdown",
    null,
    true,
    beforeCommit,
    expectedHost,
    "removal",
  );
  return result.kind === "commit-denied" || result.kind === "update-refused"
    ? { kind: "busy" }
    : result;
}

export async function requestStrictCooperativeShutdown(
  environment: Environment,
  intent: ShutdownClaimIntent,
  onHostAddressed: (() => void) | null,
  beforeCommit: BeforeCooperativeCommit | undefined,
  expectedHost: RestartTargetHost | undefined,
): Promise<StrictCooperativeShutdownOutcome> {
  // The strict restart lane belongs to the update lifecycle. Ordinary
  // restarts use requestCooperativeShutdown and carry no update cause.
  const outcome = await claimAndCommitShutdown(
    environment,
    intent === "restart" ? "restart" : "stop",
    intent,
    onHostAddressed,
    true,
    beforeCommit,
    expectedHost,
    intent === "restart" ? "update" : undefined,
  );
  return outcome.kind === "commit-denied" ? { kind: "busy" } : outcome;
}

async function claimAndCommitShutdown(
  environment: Environment,
  operation: string,
  intent: ShutdownClaimIntent,
  onHostAddressed: (() => void) | null,
  requireExact: boolean,
  beforeCommit: BeforeCooperativeCommit | undefined,
  expectedHost: RestartTargetHost | undefined,
  restartCause: undefined,
): Promise<CooperativeShutdownOutcome | { readonly kind: "commit-denied" }>;
async function claimAndCommitShutdown(
  environment: Environment,
  operation: string,
  intent: ShutdownClaimIntent,
  onHostAddressed: (() => void) | null,
  requireExact: boolean,
  beforeCommit: BeforeCooperativeCommit | undefined,
  expectedHost: RestartTargetHost | undefined,
  restartCause: "update" | "removal" | undefined,
): Promise<ShutdownCommitOutcome | UpdateRefusedOutcome>;
async function claimAndCommitShutdown(
  environment: Environment,
  operation: string,
  intent: ShutdownClaimIntent,
  onHostAddressed: (() => void) | null,
  requireExact: boolean,
  beforeCommit: BeforeCooperativeCommit | undefined,
  expectedHost: RestartTargetHost | undefined,
  restartCause: "update" | "removal" | undefined,
): Promise<ShutdownCommitOutcome | UpdateRefusedOutcome> {
  const claim = await beginShutdownClaim(
    environment,
    operation,
    intent,
    onHostAddressed,
    CLAIM_TTL_MS,
    requireExact,
    beforeCommit,
    expectedHost,
    restartCause,
  );
  if (claim.kind !== "granted") return claim;
  return claim.commit();
}

type ShutdownClaimRefusal = Exclude<
  CooperativeShutdownOutcome,
  { readonly kind: "stopped" | "hung" }
>;

export type ShutdownClaimOutcome =
  | ShutdownClaimRefusal
  | {
      readonly kind: "granted";
      readonly expiresNoEarlierThan: number;
      readonly verifyAddressedProcess: (allowAbsent: boolean) => Promise<void>;
      readonly release: () => Promise<void>;
    };

class ShutdownClaimAddressedProcessError extends Error {
  constructor() {
    super("The shutdown claim no longer identifies the published host.");
    this.name = "ShutdownClaimAddressedProcessError";
  }
}

function isShutdownClaimRefusal(error: unknown): boolean {
  return (
    isTargetAnswer(error) ||
    isTargetAnswer(finalRefusalOf(error)) ||
    isTargetAnswer(earlierRefusalOf(error))
  );
}

export function isShutdownClaimAddressedProcessError(cause: unknown): boolean {
  return cause instanceof ShutdownClaimAddressedProcessError;
}

type PendingShutdownClaim =
  | ShutdownClaimRefusal
  | UpdateRefusedOutcome
  | (Extract<ShutdownClaimOutcome, { readonly kind: "granted" }> & {
      readonly commit: () => Promise<ShutdownCommitOutcome>;
    });

/** Keep the host closed to new work without committing its own shutdown. */
export function requestShutdownClaimReporting(
  environment: Environment,
  operation: string,
  intent: ShutdownClaimIntent,
  onHostAddressed: (() => void) | null,
  ttlMs: number,
): Promise<ShutdownClaimOutcome> {
  return requestShutdownClaimReportingWithCause(
    environment,
    operation,
    intent,
    onHostAddressed,
    ttlMs,
  );
}

export async function requestShutdownClaimReportingWithCause(
  environment: Environment,
  operation: string,
  purpose: ShutdownClaimIntent | "update",
  onHostAddressed: (() => void) | null,
  ttlMs: number,
): Promise<ShutdownClaimOutcome> {
  const claim = await beginShutdownClaim(
    environment,
    operation,
    purpose === "update" ? "restart" : purpose,
    onHostAddressed,
    ttlMs,
    false,
    undefined,
    undefined,
    purpose === "update" ? "update" : undefined,
  );
  if (claim.kind === "update-refused") throw updateRefused(claim);
  return claim;
}

async function beginShutdownClaim(
  environment: Environment,
  operation: string,
  intent: ShutdownClaimIntent,
  onHostAddressed: (() => void) | null,
  ttlMs: number,
  requireExact: boolean,
  beforeCommit: BeforeCooperativeCommit | undefined,
  expectedHost: RestartTargetHost | undefined,
  restartCause: undefined,
): Promise<Exclude<PendingShutdownClaim, UpdateRefusedOutcome>>;
async function beginShutdownClaim(
  environment: Environment,
  operation: string,
  intent: ShutdownClaimIntent,
  onHostAddressed: (() => void) | null,
  ttlMs: number,
  requireExact: boolean,
  beforeCommit: BeforeCooperativeCommit | undefined,
  expectedHost: RestartTargetHost | undefined,
  restartCause: "update" | "removal" | undefined,
): Promise<PendingShutdownClaim>;
async function beginShutdownClaim(
  environment: Environment,
  operation: string,
  intent: ShutdownClaimIntent,
  onHostAddressed: (() => void) | null,
  ttlMs: number,
  requireExact: boolean,
  beforeCommit: BeforeCooperativeCommit | undefined,
  expectedHost: RestartTargetHost | undefined,
  restartCause: "update" | "removal" | undefined,
): Promise<PendingShutdownClaim> {
  const logger = createCliLogger(environment);
  const gate = guardedHostStop();
  const metadata = await readHostPidMetadata(environment);
  if (
    gate !== undefined &&
    (metadata === null || !samePublishedHostProcess(gate.host, metadata))
  ) {
    throw gate.refuse();
  }
  if (metadata === null) {
    // A bound stop may require its target until the stop has actually run.
    await verifyServiceStopTarget();
    return { kind: "no-metadata" };
  }
  if (
    metadata.processStartIdentity === null &&
    (requireExact || operation === "takeover") &&
    isHostBelowCompatibilityFloor(metadata.version)
  ) {
    if (!(await publishedHostProcessGoneAsync(metadata))) {
      throw new ReleasedHostShutdownIdentityError();
    }
    return expectedHost === undefined
      ? { kind: "no-host" }
      : { kind: "unreachable", cause: "the update's host process exited" };
  }
  if (requireExact) {
    const startIdentity = metadata.processStartIdentity;
    if (startIdentity === null) return { kind: "no-metadata" };
    if (
      expectedHost !== undefined &&
      (metadata.pid !== expectedHost.pid ||
        startIdentity !== expectedHost.startIdentity)
    ) {
      return {
        kind: "unreachable",
        cause: "the update's host process changed",
      };
    }
    const identity = await getPublishedProcessIdentityVerdict(
      metadata.pid,
      startIdentity,
    );
    if (identity === "dead" || identity === "mismatch") {
      return expectedHost === undefined
        ? { kind: "no-host" }
        : { kind: "unreachable", cause: "the update's host process exited" };
    }
    if (identity !== "current") {
      return {
        kind: "unreachable",
        cause: "host identity could not be verified",
      };
    }
  } else if (await publishedHostProcessGoneAsync(metadata)) {
    if (gate !== undefined) throw gate.refuse();
    return { kind: "no-host" };
  }
  onHostAddressed?.();
  if (!isValidLocalHostWebsocketUrl(metadata.websocketUrl)) {
    if (gate !== undefined) throw gate.refuse();
    return {
      kind: "unreachable",
      cause: "pid metadata advertises an invalid local WebSocket endpoint",
    };
  }
  const { hostId, websocketUrl, pid } = metadata;
  const endpoint = { hostId, websocketUrl };
  // The calls load here, before the claim. The host contract follows inside the
  // first of them, before that request's own time limit starts.
  const {
    callHostRpcAtEndpoint,
    callHostRpcAtExplicitEndpoint,
    callHostRpcAtEndpointRequiringCapability,
    callHostUpdateRpcAtEndpoint,
    hostRpcToCliError,
    PLAIN_DISPATCH,
  } = await import("../../internal/host-rpc");
  const sendShutdownRpc = <
    Method extends
      | "lifecycle.claimShutdown"
      | "lifecycle.commitShutdown"
      | "lifecycle.releaseShutdown",
  >(
    method: Method,
    params: RequestOfMethod<HostRpcRegistry, Method>,
  ) =>
    requireExact && restartCause !== "removal"
      ? callHostUpdateRpcAtEndpoint(
          method,
          params,
          { ...endpoint, hostVersion: metadata.version },
          null,
        )
      : callHostRpcAtEndpoint(method, params, endpoint);
  const transitionId = `cli-${operation}-${randomUUID()}`;
  const exitWorker = isWindowsHostStopWorker();
  const failedRpc = (
    error: unknown,
  ): Extract<ShutdownClaimRefusal, { readonly kind: "unreachable" }> => {
    // Authority loss must never become permission for an OS fallback.
    if (isServiceMutationAuthorityError(error)) throw error;
    // A healthy host that predates the removal check needs its own stop. Read
    // as unreachable, it would send the person to --force.
    if (
      restartCause === "removal" &&
      error instanceof HostMethodVersionUnsatisfiedError
    ) {
      throw cliError({
        code: CLI_ERROR_CODES.HOST_UNINSTALL_HOST_RUNNING,
        message:
          "Stop the host before removing Traycer. Finish work and close terminals, run 'traycer host stop', then try again.",
        details: { environment, serviceDeregistrationRequested: false },
        exitCode: 1,
      });
    }
    if (gate !== undefined) {
      if (gate.answered && !gate.authorized) throw error;
      throw gate.refuse();
    }
    const cause = error instanceof Error ? error.message : String(error);
    logger.warn("Cooperative shutdown RPC failed", {
      environment,
      operation,
      transitionId,
      hostId,
      pid,
      cause,
    });
    return { kind: "unreachable", cause };
  };
  const releaseClaim = async (token: string): Promise<boolean> => {
    reportBoundedWait("releasing the host's shutdown claim");
    try {
      const released = await sendShutdownRpc("lifecycle.releaseShutdown", {
        token,
      });
      return "released" in released;
    } catch (error) {
      // A lost release is bounded by the grant's remaining lifetime.
      logger.debug("Releasing the abandoned shutdown claim failed", {
        environment,
        operation,
        cause: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  };
  const reask = (
    deadline: number,
    params: RequestOfMethod<HostRpcRegistry, "lifecycle.claimShutdown">,
  ) => {
    const remaining = Math.ceil(deadline - performance.now());
    if (remaining <= 0) throw new Error("The shutdown claim window elapsed.");
    return callHostRpcAtExplicitEndpoint(
      "lifecycle.claimShutdown",
      params,
      endpoint,
      {
        ...PLAIN_DISPATCH,
        responseTimeoutMs: remaining,
        signal: AbortSignal.timeout(remaining),
        failFast: true,
        ...(gate === undefined
          ? {}
          : {
              reauthenticate: "before-request",
              requiredLocalHostCapability: GUARDED_HOST_STOP_CAPABILITY,
            }),
      },
    );
  };
  try {
    const ttl = Math.min(ttlMs, SHUTDOWN_CLAIM_MAX_TTL_MS);
    // The remote expiry is set only after this instant, when the host grants it.
    let expiresNoEarlierThan = performance.now() + ttl;
    const params = {
      transitionId,
      ttl,
      intent,
      ...(restartCause === "removal"
        ? { purpose: "removal" as const }
        : restartCause === undefined
          ? {}
          : { restartCause }),
    };
    const claimed = await retryWindowsHostStopClaim(
      async (deadline) => {
        await verifyServiceMutationAuthority();
        reportBoundedWait("asking the host to shut down");
        expiresNoEarlierThan = performance.now() + ttl;
        const reply =
          deadline === null
            ? restartCause === "removal"
              ? // An older host would silently drop the field.
                callHostRpcAtExplicitEndpoint(
                  "lifecycle.claimShutdown",
                  params,
                  endpoint,
                  {
                    ...PLAIN_DISPATCH,
                    requiredHostMethodVersion: REMOVAL_REQUIREMENT,
                  },
                )
              : gate === undefined
                ? sendShutdownRpc("lifecycle.claimShutdown", params)
                : callHostRpcAtEndpointRequiringCapability(
                    "lifecycle.claimShutdown",
                    params,
                    endpoint,
                    GUARDED_HOST_STOP_CAPABILITY,
                  )
            : reask(deadline, params);
        return reply.catch((error: unknown) => {
          if (
            !isServiceMutationAuthorityError(error) &&
            exitWorker &&
            isShutdownClaimRefusal(error)
          )
            return { terminalRefusal: error };
          throw error;
        });
      },
      // The strict update path parks on its first busy verdict.
      (answer) =>
        !requireExact && "denied" in answer && answer.denied === "busy",
      async (answer) => {
        if (!("granted" in answer)) return false;
        await releaseClaim(answer.granted.token);
        return true;
      },
    );
    if ("terminalRefusal" in claimed) throw claimed.terminalRefusal;
    if (gate !== undefined) gate.answered = true;
    if ("denied" in claimed) {
      if (
        claimed.denied === "update-unverified" ||
        claimed.denied === "update-unchecked"
      ) {
        if (restartCause === "update") {
          return { kind: "update-refused", denied: claimed.denied };
        }
        logger.warn(
          "The host refused a claim without the update cause as an update; read as busy",
          { lane: operation, denied: claimed.denied },
        );
      }
      return { kind: "busy" };
    }
    const { token } = claimed.granted;
    const release = async (): Promise<void> => {
      await releaseClaim(token);
    };
    if (gate !== undefined) {
      try {
        await gate.authorize();
      } catch (error) {
        await release();
        throw error;
      }
    }
    const verifyAddressedProcess = async (
      allowAbsent: boolean,
    ): Promise<void> => {
      const current = await readHostPidMetadataEvidence(environment);
      if (allowAbsent && current.kind === "absent") return;
      if (
        current.kind !== "read" ||
        !samePublishedHostProcess(metadata, current.metadata)
      ) {
        throw new ShutdownClaimAddressedProcessError();
      }
    };
    return {
      kind: "granted",
      expiresNoEarlierThan,
      verifyAddressedProcess,
      release,
      commit: async (): Promise<ShutdownCommitOutcome> => {
        let undo: (() => Promise<void>) | undefined;
        let commitSent = false;
        const waitForExactExit = async (): Promise<boolean> =>
          (await waitForPublishedProcessExit(
            getPublishedProcessIdentityVerdict,
            { pid, startIdentity: metadata.processStartIdentity },
            () => undefined,
            () => undefined,
          )) === "gone";
        try {
          await verifyServiceMutationAuthority();
          if (requireExact) await verifyAddressedProcess(false);
          if (beforeCommit !== undefined) {
            undo = await beforeCommit();
            await verifyServiceMutationAuthority();
            await verifyAddressedProcess(false);
          }
          reportBoundedWait("confirming the host's shutdown");
          if (gate !== undefined) noteStopTargetProgress("stop-ran");
          commitSent = true;
          const committed = await sendShutdownRpc("lifecycle.commitShutdown", {
            token,
          });
          if ("denied" in committed) {
            commitSent = false;
            await undo?.();
            await release();
            return { kind: "commit-denied" };
          }
        } catch (error) {
          const released = await releaseClaim(token);
          if (!commitSent || released) {
            await undo?.();
          } else if (requireExact && !isServiceMutationAuthorityError(error)) {
            // The response can be lost as this exact host closes its socket.
            // A proved exit can still use the same start-only recovery.
            reportBoundedWait("waiting for the host to exit");
            if (await waitForExactExit()) return { kind: "stopped" };
          }
          if (
            !commitSent &&
            error instanceof CliError &&
            error.code === CLI_ERROR_CODES.HOST_STOP_INTENT_UNWRITABLE
          ) {
            throw error;
          }
          return failedRpc(error);
        }
        reportBoundedWait("waiting for the host to exit");
        const exited = requireExact
          ? await waitForExactExit()
          : await waitForCooperativeExit(pid);
        return exited ? { kind: "stopped" } : { kind: "hung", pid };
      },
    };
  } catch (error) {
    if (exitWorker && isShutdownClaimRefusal(error))
      throw hostRpcToCliError(error);
    return failedRpc(error);
  }
}

// Polled with the ASYNC liveness read: this wait runs inside the host
// supervisor's lifecycle teardown for up to `EXIT_TIMEOUT_MS`, and the
// synchronous probe is a `tasklist` spawn per poll on Windows - the
// supervisor's loop would be frozen for most of the wait. `indeterminate`
// (the probe failed) is not an exit, exactly as the synchronous
// `isProcessAlive` read it.
async function waitForCooperativeExit(pid: number): Promise<boolean> {
  const deadline = Date.now() + EXIT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (await processExited(pid)) return true;
    await new Promise<void>((resolve) => {
      setTimeout(resolve, EXIT_POLL_MS);
    });
  }
  // The process may have exited during the last poll sleep, right as the
  // deadline elapsed.
  return processExited(pid);
}

async function processExited(pid: number): Promise<boolean> {
  const verdict = await verifyProcessIdentityAsync({
    pid,
    startedAtMs: null,
    startIdentity: null,
  });
  return verdict === "dead";
}

export type ForcedShutdownOutcome =
  // The host process was observed to exit (or was already gone by the time
  // the signal landed).
  | { readonly kind: "stopped" }
  // PROVEN absent: pid metadata was read and the process it names is gone -
  // either nothing occupies the pid, or an identity comparison proved the
  // occupant is an unrelated process on a recycled pid.
  | { readonly kind: "no-host" }
  // Pid metadata could not be read at all, so there is no process to signal.
  // Same non-proof caveat as `CooperativeShutdownOutcome`: a booting host may
  // not have published its endpoint yet.
  | { readonly kind: "no-metadata" }
  // pid.json RECORDS a start identity but the live occupant's could not be
  // read/compared right now. Something holds the pid and we cannot prove it
  // is the host, so nothing may be signalled: the error directions are not
  // symmetric - a refused force stop is retryable, a SIGKILL delivered to a
  // recycled pid's unrelated occupant is not. Can arise before the first
  // signal OR at the pre-SIGKILL revalidation (SIGTERM was already delivered
  // to a then-verified occupant; only the escalation is refused).
  | { readonly kind: "identity-unverified"; readonly pid: number }
  // The process survived SIGTERM through the exit grace AND a follow-up
  // SIGKILL - it is unkillable from here (uninterruptible sleep, or not ours).
  | { readonly kind: "hung"; readonly pid: number };

/**
 * Forced shutdown of a Desktop-managed host: kill the HOST CHILD process
 * directly instead of asking it to stand down.
 *
 * This deliberately signals the child named by pid.json and never touches
 * launchd: the SMAppService registration stays exactly as Desktop left it,
 * and the supervisor - which reads the stop-intent record the calling
 * command's `withStopIntent` decorator wrote before this ran - treats the
 * death as asked-for rather than a crash, so nothing relaunches the host.
 *
 * No RPC is involved at any point, which is the other half of the contract:
 * force works identically against a busy host, a wedged host, and a host
 * whose endpoint is unreachable, on every host version.
 *
 * SIGTERM first: the host's own handler runs its graceful shutdown (with its
 * force-exit watchdog), so in-flight persistence gets the same drain a
 * cooperative commit gives it. SIGKILL only after the full exit grace.
 */
export async function forceStopHostProcess(
  environment: Environment,
  operation: string,
): Promise<ForcedShutdownOutcome> {
  return await forceStopHostProcessReporting(environment, operation, null);
}

/**
 * {@link forceStopHostProcess} with `StopServiceOptions.onHostAddressed`,
 * fired by the signal engine once the record's pid is verified live and its
 * identity current - immediately before SIGTERM. Never for `no-metadata` or
 * `no-host`, nor for an identity the engine could not verify BEFORE that
 * first signal. The re-check before SIGKILL can also answer
 * `identity-unverified`, but by then SIGTERM has been delivered to a verified
 * host, and the report - already made - stands: the outcome describes how
 * the stop degraded, not whether a host was addressed.
 */
export async function forceStopHostProcessReporting(
  environment: Environment,
  operation: string,
  onHostAddressed: (() => void) | null,
): Promise<ForcedShutdownOutcome> {
  const logger = createCliLogger(environment);
  const { outcome, actedOn } = await signalHostForForcedStop(
    environment,
    onHostAddressed,
    operation,
    logger,
  );
  // A force stop's success must not leave a resurrect signal behind. The
  // desktop health monitor reads pid.json AFTER its endpoint probe fails and
  // treats ABSENCE as "deliberate stop" - metadata still present with a dead
  // endpoint is read as a crash and respawned. Only a graceful, un-wedged
  // shutdown lets the host's own handler unlink the file, so every success
  // here has to complete the writer contract on the host's behalf: `stopped`
  // covers a SIGKILL (handler never ran) and a wedged-then-dead SIGTERM;
  // `no-host` covers the stale record naming a dead or recycled pid, which
  // is precisely the state that invites the resurrection.
  //
  // A relaunched supervisor can publish a replacement during stop.
  // Only purge a matching pid and start identity to keep that replacement
  // discoverable. Cleanup is best effort because stop already succeeded.
  if (
    (outcome.kind === "stopped" || outcome.kind === "no-host") &&
    actedOn !== null
  ) {
    try {
      await removeHostPidMetadataIfUnchanged(environment, actedOn);
    } catch (error) {
      logger.warn("Could not remove pid.json after a forced stop", {
        environment,
        operation,
        cause: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return outcome;
}

/**
 * Remove `pid.json` only while it still names EXACTLY `instance` - the same
 * pid and the same process-start identity - and report whether it did.
 *
 * For a stop that has just ended `instance` and owes the machine the purge a
 * graceful host would have done itself: {@link forceStopHostProcessReporting}
 * above, and the supervisor's lifecycle teardown (`host/lifecycle-teardown.ts`).
 * The re-read is the guard: a supervisor relaunched mid-stop can publish a
 * REPLACEMENT host's record in that window, and an unconditional unlink would
 * leave that host running but undiscoverable, its absence read as a deliberate
 * stop nothing will recover. Whether `instance` is really gone is the
 * caller's to establish first; this only refuses to touch anybody else's
 * record.
 */
export async function removeHostPidMetadataIfUnchanged(
  environment: Environment,
  instance: Pick<HostPidMetadata, "pid" | "processStartIdentity">,
): Promise<boolean> {
  const current = await readHostPidMetadata(environment);
  if (
    current === null ||
    current.pid !== instance.pid ||
    current.processStartIdentity !== instance.processStartIdentity
  ) {
    return false;
  }
  await removeHostPidMetadata(environment);
  return true;
}

// The outcome plus the pid.json record the signals were aimed at (`null`
// only for `no-metadata`). The caller's purge needs the record to guarantee
// it removes the STOPPED instance's file and never a replacement's.
interface ForcedStopSignalResult {
  readonly outcome: ForcedShutdownOutcome;
  readonly actedOn: HostPidMetadata | null;
}

async function signalHostForForcedStop(
  environment: Environment,
  onHostAddressed: (() => void) | null,
  operation: string,
  logger: ILogger,
): Promise<ForcedStopSignalResult> {
  const metadata = await readHostPidMetadata(environment);
  if (metadata === null) {
    return { outcome: { kind: "no-metadata" }, actedOn: null };
  }
  // Identity before signal. A pid.json that survived a host crash can name a
  // RECYCLED pid, and liveness alone would aim SIGTERM/SIGKILL at whatever
  // unrelated process occupies it now. When the record carries the kernel's
  // start identity, require a byte-for-byte match ("current") before any
  // signal; "mismatch" proves the host is gone (only an impostor holds the
  // pid) and "indeterminate" means we cannot tell, which forbids killing.
  // A pre-identity pid.json (null field) degrades to the liveness check -
  // the best answer available for those hosts, same as every other reader.
  if (metadata.processStartIdentity !== null) {
    const identity = await getPublishedProcessIdentityVerdict(
      metadata.pid,
      metadata.processStartIdentity,
    );
    if (identity === "dead" || identity === "mismatch") {
      return { outcome: { kind: "no-host" }, actedOn: metadata };
    }
    if (identity === "indeterminate") {
      return {
        outcome: { kind: "identity-unverified", pid: metadata.pid },
        actedOn: metadata,
      };
    }
  } else if (!isProcessAlive(metadata.pid)) {
    return { outcome: { kind: "no-host" }, actedOn: metadata };
  }
  // A direct signal takes no service authority, so the stop's confirmed
  // host is asked for here, against the record this signal is aimed by -
  // before the host is reported addressed, since a refusal addresses nothing.
  await verifyServiceStopTarget();
  // Verified live and current: this signal addresses a running host.
  onHostAddressed?.();
  logger.warn("Force-stopping the running host", {
    environment,
    operation,
    hostId: metadata.hostId,
    pid: metadata.pid,
  });
  if (!signalPid(metadata.pid, "SIGTERM")) {
    return { outcome: { kind: "stopped" }, actedOn: metadata };
  }
  noteStopTargetProgress("signalled");
  if (await waitForCooperativeExit(metadata.pid)) {
    return { outcome: { kind: "stopped" }, actedOn: metadata };
  }
  logger.warn(
    "Host survived SIGTERM through the exit grace; escalating to SIGKILL",
    { environment, operation, pid: metadata.pid },
  );
  // The invariant that gated the first signal gates the second. The host can
  // exit in the last instants of the SIGTERM grace and the OS can hand its
  // pid to a stranger before the final liveness poll - at which point "still
  // alive" describes the STRANGER, and this SIGKILL is the irreversible one.
  // Revalidate immediately before it: "dead"/"mismatch" mean the host DID
  // exit after SIGTERM (the occupant, if any, is not ours), and an occupant
  // that cannot be verified must not be killed.
  if (metadata.processStartIdentity !== null) {
    const verdict = await getPublishedProcessIdentityVerdict(
      metadata.pid,
      metadata.processStartIdentity,
    );
    if (verdict === "dead" || verdict === "mismatch") {
      return { outcome: { kind: "stopped" }, actedOn: metadata };
    }
    if (verdict === "indeterminate") {
      return {
        outcome: { kind: "identity-unverified", pid: metadata.pid },
        actedOn: metadata,
      };
    }
  }
  await verifyServiceStopTarget();
  if (!signalPid(metadata.pid, "SIGKILL")) {
    return { outcome: { kind: "stopped" }, actedOn: metadata };
  }
  if (await waitForCooperativeExit(metadata.pid)) {
    return { outcome: { kind: "stopped" }, actedOn: metadata };
  }
  return { outcome: { kind: "hung", pid: metadata.pid }, actedOn: metadata };
}

/**
 * `true` when the signal was delivered; `false` when the process is already
 * gone (ESRCH). Any OTHER failure - EPERM most plausibly - throws: the
 * process is still alive and unsignalable, and reporting it "stopped" would
 * be the one lie this path must never tell.
 */
function signalPid(pid: number, signal: NodeJS.Signals): boolean {
  try {
    process.kill(pid, signal);
    return true;
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ESRCH"
    ) {
      return false;
    }
    throw error;
  }
}
