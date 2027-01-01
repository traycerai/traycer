import {
  credentialProvisionForResult,
  formatCredentialProvisionNote,
  maybeProvisionCredential,
} from "../host/install-auth";
import type { ApplyHostOutcome } from "../installer/apply";
import { NO_INSTALL_PHASE_HOOKS } from "../installer/install";
import {
  writeHostUpdateLastAttempt,
  type HostUpdateAttemptOutcome,
} from "@traycer-clients/shared/host-update";
import { errorFacts, outcomeOfThrow } from "../host/update-last-attempt";
import { runStagedHostApplyWithAttempt } from "../host/update-run";
import {
  submitDesktopActivationHandoff,
  type DesktopActivationHandoffOutcome,
} from "../host/desktop-activation-handoff";
import type { WithCliUpdateContenderOptions } from "../host/update-contender";
import { resolveAttemptAdoptionFromNonce } from "../host/update-adoption";
import { refuseUpdateOverUnstartableService } from "../host/update-service-unstartable";
import { hostHomeDir } from "../store/paths";
import { applyHostWithAttempt } from "../host/update-mutation";
import {
  macSwapAdmissionFor,
  retryWhileHostStarts,
} from "../host/mac-swap-admission";
import type { HostStartOrigin } from "../host/lifecycle-origin";
import { readHostHeldVersion } from "@traycer/protocol/config/installation";
import { readHostInstallRecord } from "../manifest/host-install";
import { readHostStagedRecord } from "../manifest/host-staged";
import { createRegistryYankLookup } from "../registry/client";
import { CLI_ERROR_CODES, CliError, cliError } from "../runner/errors";
import type { UpdateMutationCapability } from "@traycer-clients/shared/host-update";
import type {
  CommandContext,
  CommandFn,
  CommandResult,
} from "../runner/runner";

// `traycer host apply [--force] [--no-service]` - promotes the single-slot
// staged tree over the current install (Host Update Layer Redesign Tech
// Plan, "New/changed commands" > `host apply`). The entire reconcile ->
// read-records -> no-op/busy-check -> commit flow runs inside ONE
// `cli-lock` acquisition - see `installer/apply.ts`'s `applyHost`, which
// assumes it is already running under the lock, same contract as
// `installHost`.
//
// `--no-service` is internal/hidden (the desktop-owned packaged-macOS
// path) - see the registration site in `index.ts`. With `--lifecycle-origin
// desktop` and no `--force` it refuses a busy host and restarts an idle one
// around the swap (`host/mac-swap-admission.ts`). In every other case it
// changes only the files, and the app drives its own locked SMAppService
// activation cycle.
//
// SUCCESS CONTRACT, and why it deliberately differs from `host update`'s.
// Exit 0 here means THE SWAP COMMITTED - not that the host came back. A
// post-swap service start that fails is reported as `postSwapError` on an
// `applied` outcome, per `applyHost`'s explicit no-rollback contract, and
// `runningActivated` says whether a start was REQUESTED and accepted - not
// that anything is serving. See `activationOf`.
//
// That is not an accident to be aligned away. `host apply` is the low-level
// primitive whose committed/not-committed answer callers need SEPARATELY from
// convergence: Desktop's `applyStagedCliOwned` reads `postSwapError` off this
// exit-0 envelope and renders "installed, not converged" with a Doctor
// pointer, and it reserves the thrown-error path for applies that did not
// commit at all (where its recovery is "retry with force"). Desktop now trusts
// a terminal `ok` line over a non-zero exit, so the exit code no longer picks
// its branch - the contract stands on the primitive/composite split below,
// which this command's help states. `host install` and
// `host ensure` are composites of the other kind and exit non-zero on a
// failed post-swap start.
//
// `host update` is the composite and answers the other question - it stages,
// applies, then health-probes, and FAILS (`E_HOST_UPDATE_HEALTH_CHECK_FAILED`)
// when the updated host does not come back. A caller that wants "the host is
// running the new version or tell me it isn't" wants `host update`; a caller
// that wants "commit these bytes and report what happened" wants this. Both
// commands state that in their help; `activation` below makes the distinction
// readable from the payload without re-deriving it from three fields - and is
// carefully NOT called "converged", because nothing here probes health.
export interface HostApplyArgs {
  readonly force: boolean;
  readonly noService: boolean;
  readonly expectedStageFingerprint: string | null;
  readonly desktopStagedTarget?: string;
  /**
   * Install the staged bytes even when a chat store on this machine is
   * stamped in a format they cannot read, losing access to those chats.
   *
   * Separate from `--force` on purpose: force skips the BUSY probe, which
   * protects live work the operator can choose to discard, and this accepts
   * DATA loss they cannot undo by waiting.
   */
  readonly acceptStoreFormatLoss: boolean;
  /**
   * IMPLICIT apply: honour the version hold. When true, this command re-reads
   * the installed and held records UNDER its own CLI mutation lock and no-ops
   * instead of applying when the installed host IS the deliberately-held
   * instance (`installId` match) and is still viable - a held host the
   * registry has yanked voids its hold and is applied over (fail-open: an
   * unreachable registry keeps the hold). This is the ONLY place the hold is
   * decided: the desktop's launch-time (implicit) apply always passes it and
   * never pre-judges the hold from its own snapshot, because a terminal
   * downgrade can commit between any sample it takes and this lock - a
   * snapshot that suppressed the call would let that race revert a fresh
   * downgrade, or park a withdrawn one. An explicit "Update now" apply leaves this false and always
   * applies; it needs no hold write, since moving forward installs a new
   * instance whose id no longer matches the held one.
   */
  readonly respectHold: boolean;
  readonly resumeManualAttempt?: string;
  /**
   * Nonce naming a parent executor's live-lock proof, when this invocation was
   * spawned from inside a held segment. `null` for every ordinary invocation,
   * which keeps the acquire-or-refuse path exactly as it was.
   */
  readonly attemptAdoption: string | null;
  /**
   * `--lifecycle-origin`, recorded in the adoption proof the post-swap start
   * publishes (`host/lifecycle-origin.ts`). A direct `host apply` carries its
   * caller's origin; only `host update`'s own apply leg is `maintenance`.
   * `desktop` also refuses to apply over a host started in a terminal
   * (`ApplyHostOptions.lifecycleOrigin`).
   */
  readonly lifecycleOrigin: HostStartOrigin;
}

export function buildHostApplyCommand(args: HostApplyArgs): CommandFn {
  return async (ctx): Promise<CommandResult> => {
    // Set when the actuator is about to stop the host or swap its bytes, which
    // is what separates an apply that changed nothing from one that failed.
    const progress = { disturbed: false, resumedWithoutService: false };
    const home = hostHomeDir(ctx.runtime.environment);
    const facts = {
      command: "host apply" as const,
      initiator:
        args.lifecycleOrigin === "desktop"
          ? ("desktop" as const)
          : ("manual" as const),
      attemptId: null,
    };
    try {
      const reported = await runHostApply(ctx, args, progress);
      await writeHostUpdateLastAttempt(
        home,
        { ...facts, ...lastAttemptOf(reported) },
        ctx.runtime.logger,
      );
      const activation = activationOf(reported);
      let handoff: {
        readonly desktopActivationHandoff:
          | Exclude<DesktopActivationHandoffOutcome["outcome"], "nothing-to-do">
          | "start-installed"
          | "not-activated"
          | "failed";
        readonly desktopActivationHandoffError?: string;
        readonly desktopActivationPreviousPid?: number;
        readonly desktopActivationHandoffCode?: string | null;
        readonly desktopActivationHandoffDetails?: { readonly phase: string };
        readonly desktopActivationTarget?: Extract<
          DesktopActivationHandoffOutcome,
          { readonly outcome: "armed" }
        >["target"];
      } | null = null;
      const macAction =
        reported.outcome === "applied"
          ? reported.serviceLifecycle?.macSwapAction
          : undefined;
      if (macAction !== undefined && args.desktopStagedTarget !== undefined) {
        handoff = {
          desktopActivationHandoff:
            macAction === "leave-running" ? "not-activated" : macAction,
        };
      } else if (
        reported.outcome === "applied" &&
        args.desktopStagedTarget !== undefined &&
        ((args.noService &&
          (args.respectHold || progress.resumedWithoutService) &&
          (reported.serviceLifecycle?.stoppedBeforeSwap !== true ||
            reported.postSwapDeferred === true)) ||
          (process.platform === "darwin" &&
            !args.respectHold &&
            reported.postSwapDeferred === true))
      ) {
        try {
          // A paused update or a change of service owner during a strict
          // restart can leave only activation pending. Bind the handoff
          // to the new installation after releasing the apply locks.
          const result = await submitDesktopActivationHandoff(
            ctx,
            reported.record.version,
            reported.installGeneration,
            true,
          );
          const { outcome } = result;
          handoff = {
            desktopActivationHandoff:
              outcome === "nothing-to-do"
                ? result.targetRunning
                  ? "activated"
                  : "not-activated"
                : outcome === "unsupported"
                  ? "not-activated"
                  : outcome,
            ...(result.outcome === "armed"
              ? { desktopActivationTarget: result.target }
              : {}),
            ...(result.outcome === "activated"
              ? { desktopActivationPreviousPid: result.previousPid }
              : {}),
          };
        } catch (err) {
          const facts = errorFacts(err);
          handoff = {
            desktopActivationHandoff: "failed",
            desktopActivationHandoffError: facts.message,
            desktopActivationHandoffCode: facts.code,
            ...(err instanceof CliError &&
            err.code === CLI_ERROR_CODES.HOST_UPDATE_ATTEMPT_ACTIVE &&
            typeof err.details?.phase === "string"
              ? {
                  desktopActivationHandoffDetails: { phase: err.details.phase },
                }
              : {}),
          };
          ctx.runtime.logger.warn(
            "Desktop host activation handoff did not settle after the apply",
            facts,
          );
        }
      }
      ctx.runtime.logger.info("Host apply command completed", {
        environment: ctx.runtime.environment,
        outcome: reported.outcome,
        activation,
      });
      const credentialProvision =
        activation === "requested" && args.attemptAdoption === null
          ? await maybeProvisionCredential(ctx, "start", null)
          : null;
      const note = formatCredentialProvisionNote(credentialProvision);
      const human = humanSummary(reported);
      return {
        // Exit 0 alone does not establish service activation.
        data: {
          ...reported,
          activation,
          ...(handoff ?? {}),
          credentialProvision:
            credentialProvisionForResult(credentialProvision),
        },
        human: note === null ? human : `${human}; ${note}`,
        exitCode: 0,
      };
    } catch (err) {
      let targetVersion: string | null =
        args.desktopStagedTarget !== undefined &&
        args.desktopStagedTarget !== ""
          ? args.desktopStagedTarget
          : null;
      if (
        targetVersion === null &&
        !(
          err instanceof CliError &&
          err.code === CLI_ERROR_CODES.INVALID_ARGUMENT
        )
      ) {
        const staged = await readHostStagedRecord(
          ctx.runtime.environment,
        ).catch(() => null);
        targetVersion = staged?.version ?? null;
      }
      await writeHostUpdateLastAttempt(
        home,
        {
          ...facts,
          outcome: outcomeOfThrow(err, progress.disturbed),
          targetVersion,
          ...errorFacts(err),
        },
        ctx.runtime.logger,
      );
      throw err;
    }
  };
}

function lastAttemptOf(reported: ApplyHostOutcome): {
  readonly outcome: HostUpdateAttemptOutcome;
  readonly targetVersion: string | null;
  readonly code: string | null;
  readonly message: string | null;
} {
  switch (reported.outcome) {
    case "applied":
      // `applied` at best, even with the start accepted: that is a request and
      // not a host seen running. Desktop, which goes on to see it, says so.
      return {
        outcome:
          reported.postSwapDeferred === true
            ? "parked"
            : reported.postSwapError === null
              ? "applied"
              : "failed",
        targetVersion: reported.record.version,
        code: null,
        message: reported.postSwapError,
      };
    case "no-op":
      return {
        outcome: "no-op",
        targetVersion: reported.installedVersion,
        code: null,
        message: null,
      };
    default:
      return {
        outcome: "refused",
        targetVersion: null,
        code: reported.outcome,
        message: humanSummary(reported),
      };
  }
}

async function runHostApply(
  ctx: CommandContext,
  args: HostApplyArgs,
  progress: { disturbed: boolean; resumedWithoutService: boolean },
): Promise<ApplyHostOutcome> {
  const desktopTarget = args.desktopStagedTarget;
  const fingerprint = args.expectedStageFingerprint;
  if (
    (args.resumeManualAttempt !== undefined &&
      (!args.respectHold ||
        !args.noService ||
        args.force ||
        desktopTarget === undefined)) ||
    (desktopTarget !== undefined &&
      (desktopTarget === "" ||
        fingerprint === null ||
        fingerprint === "" ||
        args.attemptAdoption !== null ||
        args.lifecycleOrigin !== "desktop" ||
        (args.noService && process.platform !== "darwin")))
  ) {
    throw cliError({
      code: CLI_ERROR_CODES.INVALID_ARGUMENT,
      message:
        "host apply: --desktop-staged-target requires a Desktop apply with an exact staged fingerprint",
      details: null,
      exitCode: 1,
    });
  }
  ctx.runtime.logger.info("Host apply command started", {
    environment: ctx.runtime.environment,
    force: args.force,
    noService: args.noService,
    acceptStoreFormatLoss: args.acceptStoreFormatLoss,
  });
  // Before the lock, the busy gate or the stop: an apply whose stop and
  // restart go through a service this account could not start again.
  // `--respect-hold` is the desktop's launch-time apply and nothing else, an
  // AUTOMATIC path: it parks over a disabled task, or over another account's
  // task under a host started through it, exactly as `host update` does. An
  // explicit apply (no `--respect-hold`) is refused over the second, and
  // goes on over the first: it swaps, keeps the task disabled and says so.
  // Over another account's task with no host of this account's running
  // through it, either apply goes on and says so (`preSwapWarning`).
  // The app checks the login item itself for `--no-service`.
  const preSwapWarning = args.noService
    ? null
    : await refuseUpdateOverUnstartableService(
        ctx.runtime.environment,
        ctx.runtime.logger,
        args.respectHold ? "host apply --respect-hold" : "host apply",
      );
  const adoption = await resolveAttemptAdoptionFromNonce(
    hostHomeDir(ctx.runtime.environment),
    args.attemptAdoption,
    Date.now(),
  );
  // ONE options value for acquisition and revalidation: two literals that
  // must stay identical are how admission policies drift.
  const contenderOptions: WithCliUpdateContenderOptions = {
    environment: ctx.runtime.environment,
    reason: "host-apply",
    waitMs: 30_000,
    pollIntervalMs: 100,
    admission:
      desktopTarget === undefined ? "legacy-update-shadow" : "attempt-executor",
    adoption,
  };
  const macSwap = macSwapAdmissionFor("host apply", ctx.runtime.environment, {
    changesOnlyFiles: args.noService,
    force: args.force,
    origin: args.lifecycleOrigin,
  });
  const apply = async (
    capability: UpdateMutationCapability,
    cooperativeResume: boolean,
    manualWait: boolean,
  ): Promise<ApplyHostOutcome> => {
    progress.resumedWithoutService = cooperativeResume && args.noService;
    // The authoritative hold check for an IMPLICIT apply, made
    // HERE under the CLI mutation lock rather than trusting the desktop's
    // earlier preflight. A terminal downgrade that set the hold while the
    // launch apply was still staging is serialized behind this same lock,
    // so by the time we read the install record it reflects that downgrade
    // - and we no-op instead of reverting it. An explicit apply
    // (`respectHold: false`) skips this and always applies.
    if (args.respectHold && !manualWait) {
      const held = await readHostHeldVersion(ctx.runtime.environment);
      if (held !== null) {
        const installed = await readHostInstallRecord(ctx.runtime.environment);
        // Match on the install INSTANCE (`installId`), not the version, so
        // a later reinstall of the same version is never mistaken for the
        // held one.
        if (installed !== null && installed.installId === held.installId) {
          // A hold protects a deliberate choice from client PREFERENCE,
          // never from curation: a held host the registry has since YANKED
          // is not viable, so the hold is void and the apply proceeds. The
          // lookup fails open (offline / malformed / timed out reads as
          // not yanked), the same bias as `viability`'s yank check - a
          // network blip keeps the hold rather than reverting it.
          const yanked = await createRegistryYankLookup(
            ctx.runtime.environment,
          ).isVersionYanked(installed.version);
          if (!yanked) {
            ctx.runtime.logger.info(
              "Host apply skipped: installed host is the held one",
              {
                environment: ctx.runtime.environment,
                version: held.version,
              },
            );
            return {
              outcome: "no-op" as const,
              installedVersion: installed.version,
            };
          }
          ctx.runtime.logger.warn(
            "Host apply overriding the version hold: the held host is yanked",
            { environment: ctx.runtime.environment, version: held.version },
          );
        }
      }
    }
    // No version-hold WRITE follows a committed apply: an apply is always
    // a FORWARD move (the stage is only ever newer than the install),
    // which the hold model treats as inert via the consulting gate
    // (`held !== installed`) rather than by deleting the record - so there
    // is nothing to clear and no clear/ABA race. The `respectHold` guard
    // above is this command's only hold interaction.
    return applyHostWithAttempt(
      capability,
      contenderOptions,
      args.lifecycleOrigin,
      {
        environment: ctx.runtime.environment,
        command: "host apply",
        force: args.force,
        ...(args.respectHold && !args.force && !args.noService
          ? { shutdown: { shutdownMode: "require-cooperative" } }
          : {}),
        ...(cooperativeResume && !args.noService
          ? { requireCooperativeResume: true }
          : {}),
        // A late refusal must never park a stage the swap already consumed.
        ...((args.respectHold || desktopTarget !== undefined) &&
        !args.force &&
        !args.noService
          ? { reportPostSwapDeferralInResult: true }
          : {}),
        noService: args.noService,
        ...(macSwap === null ? {} : { macSwap }),
        expectedStageFingerprint: args.expectedStageFingerprint,
        expectedStagedVersion: desktopTarget ?? null,
        acceptStoreFormatLoss: args.acceptStoreFormatLoss,
        onProgress: (info) => ctx.progress(info),
        onWillCommitStaged: null,
        onWillDisruptHost: () => {
          progress.disturbed = true;
        },
        // The executor owns the park if the busy gate leaves the bytes staged.
        hooks: NO_INSTALL_PHASE_HOOKS,
      },
    );
  };
  const desktopStaged =
    desktopTarget === undefined || fingerprint === null
      ? null
      : {
          targetVersion: desktopTarget,
          stageFingerprint: fingerprint,
          noService: args.noService,
          force: args.force,
          respectHold: args.respectHold,
          ...(args.resumeManualAttempt === undefined
            ? {}
            : { resumeManualAttempt: args.resumeManualAttempt }),
          acceptStoreFormatLoss: args.acceptStoreFormatLoss,
        };
  const outcome = await retryWhileHostStarts(macSwap, () =>
    runStagedHostApplyWithAttempt(contenderOptions, desktopStaged, apply),
  );
  // The swap ran over another account's task with no host of this
  // account's behind it: the lifecycle had no registration of its own to
  // refuse, so the pre-claim read's warning is the one the result carries.
  return outcome.outcome === "applied" &&
    outcome.postSwapWarning === null &&
    preSwapWarning !== null
    ? { ...outcome, postSwapWarning: preSwapWarning }
    : outcome;
}

/**
 * What happened to the SERVICE after the bytes committed - deliberately not
 * "is the host healthy?", which this command never asks.
 *
 * Naming this `converged` would have been the overclaim. `runningActivated`
 * means the post-swap start/restart returned without throwing, and on macOS
 * `launchctl kickstart` returns as soon as launchd ACCEPTS the request - a job
 * that is registered but unspawnable answers success (the same "requested, not
 * started" caveat `service/index.ts` records for `agentStartRequested`). So
 * the strongest honest value here is "requested".
 *
 *   - `requested`      the post-swap start/restart was accepted. NOT proof the
 *                      host is serving; `traycer host update` health-probes,
 *                      and `traycer host status` answers it directly.
 *   - `failed`         the post-swap start/restart REQUEST threw
 *                      (`postSwapError`). Bytes are committed; whether
 *                      anything is still serving was not checked.
 *   - `not-attempted`  the swap committed without a request to start.
 *   - `null`           nothing was committed (`no-op`,
 *                      `stage-fingerprint-mismatch`,
 *                      `stage-version-mismatch`), so there is no
 *                      activation to report. NOT `failed`: those outcomes
 *                      never touch or probe the running host, and reporting a
 *                      failure for a healthy, already-current install would be
 *                      a claim this command never made.
 */
type ApplyActivation = "requested" | "failed" | "not-attempted" | null;

function activationOf(outcome: ApplyHostOutcome): ApplyActivation {
  if (outcome.outcome !== "applied") return null;
  if (outcome.postSwapError !== null) return "failed";
  return outcome.runningActivated ? "requested" : "not-attempted";
}

function humanSummary(outcome: ApplyHostOutcome): string {
  if (outcome.outcome === "no-op") {
    return `host already at ${outcome.installedVersion} (no-op)`;
  }
  if (outcome.outcome === "stage-fingerprint-mismatch") {
    return "staged host changed after eligibility; retry against the current stage";
  }
  if (outcome.outcome === "stage-version-mismatch") {
    return `staged host is ${outcome.actualStagedVersion}, not the requested ${outcome.expectedStagedVersion}; retry against the current stage`;
  }
  // Report the activation request only. Without a health probe, a process
  // still serving the old bytes could go unnoticed.
  if (outcome.postSwapError !== null) {
    return `applied host ${outcome.record.version}, but the post-swap start/restart request failed: ${outcome.postSwapError} - liveness was not checked; run 'traycer host status' to see what is running, then 'traycer host doctor'`;
  }
  // Applied, and not a failure: the service was left as its owner has it.
  if (outcome.postSwapWarning !== null) {
    return `applied host ${outcome.record.version}. ${outcome.postSwapWarning.message}`;
  }
  if (!outcome.runningActivated) {
    return `applied host ${outcome.record.version}, but no start was run, so the new bytes are not active yet - run 'traycer host status' to see what is running`;
  }
  return `applied host ${outcome.record.version} (previous: ${outcome.previous?.version ?? "none"})`;
}
